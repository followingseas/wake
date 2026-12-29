import { app, autoUpdater as squirrel, type BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import type {
  UpdateCheckError,
  UpdateEvent,
  UpdateFailure,
  UpdateInfo,
  UpdateState
} from '../../shared/types'
import { failureToReport, nextBanner, type UpdateBannerState } from '../../shared/updateBanner'

const RELEASES_PAGE = 'https://github.com/followingseas/wake/releases/latest'

interface ParsedVersion {
  core: bigint[]
  /** 정식 릴리스면 비어 있다 */
  prerelease: string[]
}

function parseVersion(version: string): ParsedVersion {
  // 빌드 메타데이터(+…)는 순서에 영향을 주지 않으므로 버린다
  const [body] = version.replace(/^v/, '').split('+')
  const dash = body.indexOf('-')
  const core = dash === -1 ? body : body.slice(0, dash)
  return {
    // semver 는 숫자의 크기를 제한하지 않는다. Number 로 바꾸면 2^53 을 넘는 값이 뭉개진다
    core: core.split('.').map((part) => BigInt(/^\s*\d+/.exec(part)?.[0] ?? 0)),
    prerelease: dash === -1 ? [] : body.slice(dash + 1).split('.')
  }
}

/** 양수면 a 가 높다. 규칙은 https://semver.org/#spec-item-11 을 따른다 */
function comparePrerelease(a: string[], b: string[]): number {
  // 정식 릴리스는 같은 버전의 어떤 프리릴리스보다도 높다
  if (a.length === 0 || b.length === 0) return b.length - a.length
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i] === b[i]) continue
    const aNumeric = /^\d+$/.test(a[i])
    const bNumeric = /^\d+$/.test(b[i])
    if (aNumeric && bNumeric) {
      const x = BigInt(a[i])
      const y = BigInt(b[i])
      // 앞의 0만 다르면 같은 값이다
      if (x === y) continue
      return x < y ? -1 : 1
    }
    // 숫자 조각은 문자 조각보다 낮다
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1
    return a[i] < b[i] ? -1 : 1
  }
  return a.length - b.length
}

export function isNewer(latest: string, current: string): boolean {
  const a = parseVersion(latest)
  const b = parseVersion(current)
  for (let i = 0; i < Math.max(a.core.length, b.core.length); i += 1) {
    const x = a.core[i] ?? 0n
    const y = b.core[i] ?? 0n
    if (x !== y) return x > y
  }
  return comparePrerelease(a.prerelease, b.prerelease) > 0
}

/** app.isPackaged 만 본다 — 서명이 없으면 설치 단계에서 error 이벤트로 드러난다. dev 는 legacy 확인(updater.ts) */
export function isAutoUpdateSupported(): boolean {
  return app.isPackaged
}

// 창을 닫았다 다시 열어도 업데이트는 이어지므로, 진행 상태는 창이 아니라 모듈이 갖는다
let target: BrowserWindow | null = null
let reopenWindow: () => void = () => undefined
/** 렌더러가 이벤트를 듣고 있다. 그 전에 보낸 이벤트는 사라진다 */
let listening = false
let banner: UpdateBannerState | null = null
let missedFailure: UpdateFailure | null = null
/** autoUpdater.currentVersion 은 설치된 버전이라 진행률에 쓸 수 없다. 받고 있는 버전을 기억해 둔다 */
let pendingVersion: string | null = null
/** macOS: 다 받아서 Squirrel 이 가져가는 중인 버전 */
let stagingVersion: string | null = null
/** macOS: 방금 난, 가져가는 중도 설치 중도 아닌 Squirrel 오류 */
let feedError: Error | null = null
/** macOS: Squirrel 이 이 앱의 서명을 읽지 못해 거부했다. 앱을 다시 설치하기 전에는 바뀌지 않는다 */
let squirrelRejection: Error | null = null
/** 사용자가 [지금 재시작]을 눌렀고 앱이 끝나기를 기다린다 */
let installing = false
/** 마지막으로 알린 실패. macOS 에서는 같은 오류가 이벤트와 Promise 양쪽으로 오기도 한다 */
let reportedError: unknown = null

function send(event: UpdateEvent): void {
  const failure = failureToReport(banner, event)
  banner = nextBanner(banner, event)
  if (listening && target && !target.isDestroyed()) target.webContents.send('update:event', event)
  else if (failure) missedFailure = failure
}

/** 새로 열거나 새로고침한 창이 이벤트를 듣기 시작한 뒤에 부른다. 알리지 못한 실패는 한 번만 돌려준다 */
export function takeUpdateState(): UpdateState {
  listening = true
  const state = { banner, missedFailure }
  missedFailure = null
  return state
}

function reportFailure(stage: UpdateFailure, error: unknown): void {
  if (error === reportedError) return
  reportedError = error
  console.error(`[update] ${stage === 'download' ? '다운로드' : '설치'} 실패`, error)
  send({ type: 'error', stage, message: error instanceof Error ? error.message : String(error) })
}

const onSquirrelReady = (): void => {
  if (stagingVersion === null) return
  send({ type: 'ready', version: stagingVersion })
  stagingVersion = null
}

const onSquirrelError = (error: Error): void => {
  if (stagingVersion === null && !installing) {
    // setFeedURL 이 앱 서명을 읽지 못하면 이 오류에 바로 이어 update-downloaded 가 온다. 거기서
    // 판단하도록 이번 차례에만 남긴다. 설치에 실패한 뒤에는 창을 닫을 때마다 Electron 이 설치를 다시
    // 시도해 그 오류도 여기로 오는데, 사용자가 요청한 것이 아니므로 알리지 않는다
    feedError = error
    setImmediate(() => {
      feedError = null
    })
    return
  }
  const restarting = installing
  stagingVersion = null
  installing = false
  reportFailure('install', error)
  // [지금 재시작]은 창을 모두 닫은 다음 설치를 시도한다. 실패하면 앱만 창 없이 남으므로 다시 연다
  if (restarting && target?.isDestroyed()) reopenWindow()
}

const onSquirrelEmpty = (): void => {
  if (stagingVersion !== null) onSquirrelError(new Error('Squirrel did not take the update'))
}

/** reopen 은 설치하려고 창을 닫았다가 실패했을 때 창을 다시 여는 데 쓴다 */
export function initAutoUpdate(window: BrowserWindow, reopen: () => void): void {
  if (!isAutoUpdateSupported()) return

  target = window
  reopenWindow = reopen
  listening = false
  window.webContents.on('did-start-navigation', (details) => {
    // 새로고침하면 렌더러가 처음부터 다시 듣는다. 그때까지의 이벤트는 상태로 전한다
    if (target === window && details.isMainFrame && !details.isSameDocument) listening = false
  })
  const isMac = process.platform === 'darwin'

  // autoUpdater 는 모듈 싱글턴이다. 창을 다시 열 때 리스너가 쌓이고 죽은 창의 클로저가 남는다
  autoUpdater.removeAllListeners()

  // 다운로드는 사용자가 배너에서 승인해야 시작한다 (downloadUpdate)
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on('update-available', (info) => {
    pendingVersion = info.version
    send({ type: 'available', version: info.version })
  })
  autoUpdater.on('download-progress', (progress) => {
    // 어느 버전을 받는지 모르면 "새 버전 v 다운로드 중" 같은 빈 안내가 된다. 차라리 침묵한다
    if (pendingVersion === null) return
    send({ type: 'downloading', version: pendingVersion, percent: Math.round(progress.percent) })
  })
  autoUpdater.on('update-downloaded', (info) => {
    if (!isMac) {
      send({ type: 'ready', version: info.version })
      return
    }
    // MacUpdater 는 이 이벤트를 낸 다음에야 Squirrel 에게 파일을 가져가라고 시킨다. Squirrel 이
    // 실패하면 재시작을 눌러도 앱이 끝나지 않으므로, 답을 받은 뒤에 준비 완료를 알린다
    if (feedError) {
      // Squirrel 은 앱을 거부한 뒤의 확인에 아무 답도 하지 않는다
      squirrelRejection = feedError
      reportFailure('install', feedError)
      return
    }
    stagingVersion = info.version
    send({ type: 'preparing', version: info.version })
  })
  // 리스너가 없으면 EventEmitter 가 예외를 던지므로 늘 듣는다. 확인과 다운로드의 실패는 각 호출의
  // Promise 로도 오고, macOS 의 설치 실패는 아래에서 Squirrel 에게 직접 듣는다. 남는 것은 Linux 에서
  // 설치 명령이 실패한 경우다. Windows 는 설치 프로그램의 결과를 기다리지 않고 앱을 끝낸다
  autoUpdater.on('error', (error) => {
    if (isMac || !installing) return
    installing = false
    reportFailure('install', error)
  })

  if (isMac) {
    // removeAllListeners 를 쓰면 MacUpdater 가 등록한 리스너까지 지워진다
    squirrel.off('update-downloaded', onSquirrelReady).on('update-downloaded', onSquirrelReady)
    squirrel
      .off('update-not-available', onSquirrelEmpty)
      .on('update-not-available', onSquirrelEmpty)
    squirrel.off('error', onSquirrelError).on('error', onSquirrelError)
  }
}

function checkErrorReason(error: unknown): UpdateCheckError {
  const message = error instanceof Error ? error.message : String(error)
  // electron-updater 는 원래 오류를 새 오류의 메시지에 넣어 다시 던지기도 해서 앞부분만 봐서는 모른다.
  // 뒤에 붙는 피드 원문에는 릴리스 노트가 들어 있으므로 보지 않는다
  return message.split('\nXML:')[0].includes('net::ERR_') ? 'network' : 'server'
}

/** 이 설치 방식에서 자동 업데이트를 쓸 수 없으면 null (AppImage 를 풀어서 실행한 경우 등) */
export async function checkViaAutoUpdater(): Promise<UpdateInfo | null> {
  const currentVersion = app.getVersion()
  try {
    const result = await autoUpdater.checkForUpdates()
    if (result === null) return null
    const latestVersion = result.updateInfo.version
    return {
      currentVersion,
      latestVersion,
      hasUpdate: isNewer(latestVersion, currentVersion),
      url: RELEASES_PAGE,
      auto: true
    }
  } catch (error) {
    console.error('[update] 업데이트 확인 실패', error)
    return {
      currentVersion,
      latestVersion: null,
      hasUpdate: false,
      url: RELEASES_PAGE,
      auto: true,
      error: checkErrorReason(error)
    }
  }
}

/**
 * 사용자가 배너에서 승인했을 때만 호출한다. update-available 이 뜬 뒤라야 하고, 그 전이면
 * electron-updater 가 거부한다. 실패는 'error' 이벤트로 렌더러에 전달된다
 */
export async function downloadUpdate(): Promise<void> {
  // 거부당한 다운로드의 Promise 는 끝나지 않는다. 다시 부르면 같은 Promise 를 계속 기다리게 된다
  if (squirrelRejection) {
    send({ type: 'error', stage: 'install', message: squirrelRejection.message })
    throw squirrelRejection
  }
  if (banner?.mode === 'available') banner = { mode: 'requested', version: banner.version }
  try {
    await autoUpdater.downloadUpdate()
  } catch (error) {
    reportFailure('download', error)
    throw error
  }
}

export function installUpdate(): void {
  installing = true
  autoUpdater.quitAndInstall()
}
