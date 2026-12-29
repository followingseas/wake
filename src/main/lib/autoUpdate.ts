import { app, type BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateCheckError, UpdateEvent, UpdateInfo } from '../../shared/types'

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

export function initAutoUpdate(window: BrowserWindow): void {
  if (!isAutoUpdateSupported()) return

  const send = (event: UpdateEvent): void => {
    if (!window.isDestroyed()) window.webContents.send('update:event', event)
  }

  // autoUpdater 는 모듈 싱글턴이다. 창을 다시 열 때 리스너가 쌓이고 죽은 창의 클로저가 남는다
  autoUpdater.removeAllListeners()

  // 다운로드는 사용자가 배너에서 승인해야 시작한다 (downloadUpdate)
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  // autoUpdater.currentVersion 은 설치된 버전이라 진행률에 쓸 수 없다. 받고 있는 버전을 기억해 둔다
  let pendingVersion: string | null = null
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
    send({ type: 'ready', version: info.version })
  })
  autoUpdater.on('error', (error) => {
    // 오류는 막지 않고 그대로 올린다. 사용자에게 보일지와 배너를 어떻게 되돌릴지는 렌더러가 정한다
    send({ type: 'error', message: error.message })
  })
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
  try {
    await autoUpdater.downloadUpdate()
  } catch (error) {
    // 취소는 'error' 이벤트를 내지 않는다. 삼키면 배너가 승인 상태에 갇히므로 렌더러까지 올린다
    console.error('[update] 다운로드 실패', error)
    throw error
  }
}

export function installUpdate(): void {
  autoUpdater.quitAndInstall()
}
