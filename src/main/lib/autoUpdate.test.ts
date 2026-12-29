import { EventEmitter } from 'events'
import { autoUpdater as electronAutoUpdater, type BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as AutoUpdate from './autoUpdate'
import { isNewer } from './autoUpdate'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('events')
  return {
    app: { isPackaged: true, getVersion: () => '0.9.0' },
    // macOS 의 Squirrel. MacUpdater 도 같은 객체를 듣는다
    autoUpdater: new EventEmitter()
  }
})

vi.mock('electron-updater', async () => {
  const { EventEmitter } = await import('events')
  const fake = Object.assign(new EventEmitter(), {
    autoDownload: true, // 기본값 — initAutoUpdate 가 이걸 끄는지 본다
    autoInstallOnAppQuit: true,
    // 회귀 방지용 — 진행률이 이 값으로 되돌아가면 아래 버전 테스트가 깨진다
    currentVersion: { version: '0.9.0' },
    checkForUpdates: vi.fn(),
    // 실제 downloadUpdate 는 Promise<string[]> 를 돌려주고 실패하면 거부한다
    downloadUpdate: vi.fn(() => Promise.resolve([])),
    quitAndInstall: vi.fn()
  })
  return { autoUpdater: fake }
})

/** initAutoUpdate 가 쓰는 만큼만 갖춘 창 대역 */
function fakeWindow(destroyed = false): {
  window: BrowserWindow
  sent: unknown[]
  close: () => void
} {
  const sent: unknown[] = []
  let closed = destroyed
  const window = {
    isDestroyed: () => closed,
    webContents: Object.assign(new EventEmitter(), {
      send: (channel: string, payload: unknown) => {
        if (channel === 'update:event') sent.push(payload)
      }
    })
  }
  const close = (): void => {
    closed = true
  }
  return { window: window as unknown as BrowserWindow, sent, close }
}

const updater = autoUpdater as unknown as EventEmitter & {
  autoDownload: boolean
  checkForUpdates: ReturnType<typeof vi.fn>
  downloadUpdate: ReturnType<typeof vi.fn>
  quitAndInstall: ReturnType<typeof vi.fn>
}
const squirrel = electronAutoUpdater as unknown as EventEmitter

// 진행 상태를 모듈이 들고 있으므로 테스트마다 새로 읽는다
let lib: typeof AutoUpdate

/** 창을 열고 렌더러가 이벤트를 듣기 시작한 데까지 */
function openWindow(window: BrowserWindow, reopen: () => void = () => undefined): void {
  lib.initAutoUpdate(window, reopen)
  lib.takeUpdateState()
}

/** 실제 MacUpdater 처럼 Squirrel 의 오류를 electron-updater 의 'error' 로도 다시 낸다 */
function setPlatform(platform: NodeJS.Platform): void {
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
  if (platform === 'darwin') squirrel.on('error', (error) => updater.emit('error', error))
}

beforeEach(async () => {
  updater.removeAllListeners()
  squirrel.removeAllListeners()
  updater.autoDownload = true
  vi.clearAllMocks()
  updater.downloadUpdate.mockImplementation(() => Promise.resolve([]))
  updater.quitAndInstall.mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  setPlatform('win32')
  vi.resetModules()
  lib = await import('./autoUpdate')
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('initAutoUpdate', () => {
  it('새 버전을 찾으면 다운로드하지 않고 확인 이벤트를 보낸다', () => {
    const { window, sent } = fakeWindow()
    openWindow(window)

    updater.emit('update-available', { version: '0.9.1' })

    expect(sent).toEqual([{ type: 'available', version: '0.9.1' }])
    expect(updater.downloadUpdate).not.toHaveBeenCalled()
  })

  it('autoDownload 를 꺼서 라이브러리가 스스로 받지 않게 한다', () => {
    openWindow(fakeWindow().window)

    expect(updater.autoDownload).toBe(false)
  })

  it('진행률은 설치된 버전이 아니라 받고 있는 버전을 알린다', () => {
    const { window, sent } = fakeWindow()
    openWindow(window)

    updater.emit('update-available', { version: '0.9.1' })
    updater.emit('download-progress', { percent: 41.6 })

    expect(sent.at(-1)).toEqual({ type: 'downloading', version: '0.9.1', percent: 42 })
  })

  it('어느 버전을 받는지 모르면 진행률을 알리지 않는다', () => {
    const { window, sent } = fakeWindow()
    openWindow(window)

    updater.emit('download-progress', { percent: 30 })

    expect(sent).toEqual([])
  })

  it.each(['win32', 'linux'] as const)('%s 에서는 다 받으면 바로 설치할 수 있다', (platform) => {
    setPlatform(platform)
    const { window, sent } = fakeWindow()
    openWindow(window)

    updater.emit('update-downloaded', { version: '0.9.1' })

    expect(sent).toEqual([{ type: 'ready', version: '0.9.1' }])
  })

  // 확인 실패도 'error' 로 온다. 받는 중에 온 것을 올리면 멀쩡한 다운로드가 끊긴 것으로 보인다
  it('업데이트 확인의 오류는 이벤트로 올리지 않는다', () => {
    const { window, sent } = fakeWindow()
    openWindow(window)

    // electron-updater 는 error 를 (에러, 스택) 두 인자로 발행한다
    updater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'), 'stack')

    expect(sent).toEqual([])
  })

  it('창이 이미 닫혔으면 아무것도 보내지 않는다', () => {
    const { window, sent } = fakeWindow(true)
    openWindow(window)

    updater.emit('update-available', { version: '0.9.1' })

    expect(sent).toEqual([])
  })

  // autoUpdater 는 모듈 싱글턴이라, 창을 닫았다 다시 열면 리스너가 쌓이고 죽은 창의 클로저가 남는다
  it('창을 다시 열면 이전 창의 리스너를 남기지 않는다', () => {
    const first = fakeWindow()
    openWindow(first.window)
    const second = fakeWindow()
    openWindow(second.window)

    updater.emit('update-available', { version: '0.9.1' })

    expect(first.sent).toEqual([])
    expect(second.sent).toEqual([{ type: 'available', version: '0.9.1' }])
  })
})

describe('macOS 의 설치 준비', () => {
  const stage = (): unknown[] => {
    setPlatform('darwin')
    const { window, sent } = fakeWindow()
    openWindow(window)
    // MacUpdater 는 이 이벤트를 낸 다음에야 Squirrel 에게 파일을 가져가라고 시킨다
    updater.emit('update-downloaded', { version: '0.9.1' })
    return sent
  }

  it('Squirrel 이 가져가기 전에는 준비 완료를 알리지 않는다', () => {
    expect(stage()).toEqual([{ type: 'preparing', version: '0.9.1' }])
  })

  it('Squirrel 이 가져가면 준비 완료를 알린다', () => {
    const sent = stage()

    squirrel.emit('update-downloaded')

    expect(sent.slice(1)).toEqual([{ type: 'ready', version: '0.9.1' }])
  })

  it('Squirrel 이 실패하면 한 번만 알리고, 다시 받으면 준비 완료까지 간다', async () => {
    const sent = stage()
    // 파일을 넘기는 도중의 실패는 이벤트와 downloadUpdate 의 거부로 같은 오류가 온다
    const error = new Error('Could not locate update bundle')
    updater.downloadUpdate.mockImplementation(async () => {
      squirrel.emit('error', error)
      throw error
    })

    await expect(lib.downloadUpdate()).rejects.toThrow(error)
    expect(sent.slice(1)).toEqual([{ type: 'error', stage: 'install', message: error.message }])

    updater.downloadUpdate.mockImplementation(async () => {
      updater.emit('update-downloaded', { version: '0.9.1' })
      squirrel.emit('update-downloaded')
      return []
    })
    await lib.downloadUpdate()
    expect(sent.slice(2)).toEqual([
      { type: 'preparing', version: '0.9.1' },
      { type: 'ready', version: '0.9.1' }
    ])
  })

  it('Squirrel 이 받을 것이 없다고 답해도 준비 중에 갇히지 않는다', () => {
    const sent = stage()

    squirrel.emit('update-not-available')

    expect(sent.at(-1)).toMatchObject({ type: 'error', stage: 'install' })
  })

  // 준비하는 동안 다시 확인하다 실패해도 Squirrel 은 계속 가져가고 있다
  it('업데이트 확인이 실패해도 설치 준비는 이어진다', () => {
    const sent = stage()

    updater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'), 'stack')
    squirrel.emit('update-downloaded')

    expect(sent.slice(1)).toEqual([{ type: 'ready', version: '0.9.1' }])
  })

  // 앱 서명을 읽지 못하면 오류가 update-downloaded 보다 먼저 오고, 그 뒤로는 아무 답이 없다.
  // downloadUpdate 의 Promise 도 끝나지 않는다
  it('Squirrel 이 앱을 거부하면 준비 중으로 넘어가지 않고, 다시 눌러도 바로 알린다', async () => {
    setPlatform('darwin')
    const { window, sent } = fakeWindow()
    openWindow(window)
    const message = 'Could not get code signature for running application'
    const failure = { type: 'error', stage: 'install', message }
    updater.downloadUpdate.mockImplementation(() => new Promise(() => undefined))

    void lib.downloadUpdate()
    squirrel.emit('error', new Error(message))
    updater.emit('update-downloaded', { version: '0.9.1' })
    expect(sent).toEqual([failure])

    await expect(lib.downloadUpdate()).rejects.toThrow(message)
    expect(sent).toEqual([failure, failure])
  })

  it('준비하는 동안 창을 닫았다 열면 새 창에 준비 완료를 한 번 알린다', () => {
    const sent = stage()
    const second = fakeWindow()
    openWindow(second.window)

    squirrel.emit('update-downloaded')

    expect(sent).toHaveLength(1)
    expect(second.sent).toEqual([{ type: 'ready', version: '0.9.1' }])
  })
})

describe('checkViaAutoUpdater', () => {
  it('새 버전이 있으면 알린다', async () => {
    updater.checkForUpdates.mockResolvedValue({ updateInfo: { version: '0.9.1' } })

    const info = await lib.checkViaAutoUpdater()

    expect(info).toMatchObject({ latestVersion: '0.9.1', hasUpdate: true, auto: true })
    expect(info?.error).toBeUndefined()
  })

  // 오류 문구는 electron-updater 6.8.9 의 GitHubProvider 가 내는 모양이다
  it.each([
    ['오프라인', 'net::ERR_INTERNET_DISCONNECTED', 'network'],
    [
      '최신 태그를 찾는 중에 끊김',
      'Cannot parse releases feed: Error: Unable to find latest version on GitHub (…): Error: net::ERR_CONNECTION_RESET,\nXML:\n<feed/>',
      'network'
    ],
    ['시간 초과', 'net::ERR_TIMED_OUT', 'network'],
    [
      '릴리스 노트에 오류 이름이 든 피드의 403',
      'Cannot parse releases feed: Error: Unable to find latest version on GitHub (…): HttpError: 403,\nXML:\n<content>net::ERR_FAILED</content>',
      'server'
    ],
    ['GitHub 403', '403 Forbidden\n"method: GET url: https://github.com/…"', 'server'],
    [
      '피드 404',
      'Cannot find latest-mac.yml in the latest release artifacts (…): HttpError: 404 Not Found',
      'server'
    ],
    ['깨진 피드', 'Cannot parse update info from latest-mac.yml in the latest release', 'server']
  ])('%s 은 최신 버전으로 보이지 않는다', async (_name, message, error) => {
    updater.checkForUpdates.mockRejectedValue(new Error(message))

    expect(await lib.checkViaAutoUpdater()).toMatchObject({ latestVersion: null, error })
  })

  it('자동 업데이트를 못 쓰는 설치 방식이면 null 을 돌려준다', async () => {
    updater.checkForUpdates.mockResolvedValue(null)

    expect(await lib.checkViaAutoUpdater()).toBeNull()
  })
})

describe('downloadUpdate', () => {
  it('라이브러리에 다운로드를 시작시킨다', async () => {
    await lib.downloadUpdate()

    expect(updater.downloadUpdate).toHaveBeenCalledOnce()
  })

  // 취소는 electron-updater 가 'error' 이벤트를 내지 않는다. 여기서 삼키면 배너가 승인 상태에
  // 갇혀 다시 누를 수도 없다
  it('실패를 이벤트로 알리고 호출자에게도 올린다', async () => {
    const { window, sent } = fakeWindow()
    openWindow(window)
    updater.downloadUpdate.mockImplementation(() => Promise.reject(new Error('cancelled')))

    await expect(lib.downloadUpdate()).rejects.toThrow('cancelled')
    expect(sent).toEqual([{ type: 'error', stage: 'download', message: 'cancelled' }])
  })
})

describe('installUpdate', () => {
  // Linux 에서는 설치 명령이 실패하면 앱을 끝내지 않고 'error' 만 낸다
  it('설치 명령이 실패하면 알린다', () => {
    setPlatform('linux')
    const { window, sent } = fakeWindow()
    openWindow(window)
    updater.quitAndInstall.mockImplementation(() => {
      updater.emit('error', new Error('Command pkexec exited with code 126'), 'stack')
    })

    lib.installUpdate()

    expect(sent).toEqual([
      { type: 'error', stage: 'install', message: 'Command pkexec exited with code 126' }
    ])
  })

  it('설치에 실패한 뒤의 확인 오류를 설치 실패로 다시 알리지 않는다', () => {
    const { window, sent } = fakeWindow()
    openWindow(window)
    updater.quitAndInstall.mockImplementation(() => {
      updater.emit('error', new Error('cannot install'), 'stack')
    })

    lib.installUpdate()
    updater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'), 'stack')

    expect(sent).toHaveLength(1)
  })
})

describe('macOS 의 재시작 실패', () => {
  const failure = new Error('Could not launch ShipIt')

  /** 준비 완료에서 재시작을 누르고 실패한 데까지. Electron 은 창을 모두 닫은 다음 설치를 시도한다 */
  function failRestart(): ReturnType<typeof vi.fn> {
    setPlatform('darwin')
    const reopen = vi.fn()
    const { window, close } = fakeWindow()
    openWindow(window, reopen)
    updater.emit('update-available', { version: '0.9.1' })
    updater.emit('update-downloaded', { version: '0.9.1' })
    squirrel.emit('update-downloaded')
    updater.quitAndInstall.mockImplementation(() => {
      close()
      squirrel.emit('error', failure)
    })
    lib.installUpdate()
    return reopen
  }

  it('창을 다시 열고 새 창이 실패를 한 번 알리게 한다', () => {
    expect(failRestart()).toHaveBeenCalledOnce()

    lib.initAutoUpdate(fakeWindow().window, vi.fn())
    const banner = { mode: 'ready', version: '0.9.1' }
    expect(lib.takeUpdateState()).toEqual({ banner, missedFailure: 'install' })
    expect(lib.takeUpdateState()).toEqual({ banner, missedFailure: null })
  })

  it('창이 아직 열려 있으면 또 열지 않고 그 창에 알린다', () => {
    setPlatform('darwin')
    const reopen = vi.fn()
    const { window, sent } = fakeWindow()
    openWindow(window, reopen)

    lib.installUpdate()
    squirrel.emit('error', failure)

    expect(reopen).not.toHaveBeenCalled()
    expect(sent).toEqual([{ type: 'error', stage: 'install', message: failure.message }])
  })

  it('재시작을 누르지 않았으면 창 없이 난 실패로 창을 열지 않는다', () => {
    setPlatform('darwin')
    const reopen = vi.fn()
    const { window, close } = fakeWindow()
    openWindow(window, reopen)
    updater.emit('update-downloaded', { version: '0.9.1' })
    close()

    squirrel.emit('error', failure)

    expect(reopen).not.toHaveBeenCalled()
    expect(lib.takeUpdateState().missedFailure).toBe('install')
  })

  // 한 번 실패한 뒤에는 마지막 창이 닫힐 때마다 Electron 이 설치를 다시 시도한다
  it('창을 닫을 때 다시 난 오류는 알리지 않고, 다음 다운로드도 막지 않는다', async () => {
    failRestart()
    const reopen = vi.fn()
    const second = fakeWindow()
    openWindow(second.window, reopen)

    second.close()
    squirrel.emit('error', new Error('Could not launch ShipIt'))
    await new Promise((resolve) => setImmediate(resolve))

    expect(reopen).not.toHaveBeenCalled()
    const third = fakeWindow()
    lib.initAutoUpdate(third.window, vi.fn())
    expect(lib.takeUpdateState().missedFailure).toBeNull()
    updater.downloadUpdate.mockImplementation(async () => {
      updater.emit('update-downloaded', { version: '0.9.2' })
      return []
    })
    await lib.downloadUpdate()
    expect(third.sent).toEqual([{ type: 'preparing', version: '0.9.2' }])
  })
})

describe('takeUpdateState', () => {
  it('업데이트가 없으면 이어받을 것도 없다', () => {
    openWindow(fakeWindow().window)

    expect(lib.takeUpdateState()).toEqual({ banner: null, missedFailure: null })
  })

  it('창을 닫았다 열면 진행 중이던 단계를 이어받는다', async () => {
    setPlatform('darwin')
    const first = fakeWindow()
    openWindow(first.window)
    const resume = (): unknown => {
      lib.initAutoUpdate(fakeWindow().window, vi.fn())
      return lib.takeUpdateState().banner
    }

    updater.emit('update-available', { version: '0.9.1' })
    expect(resume()).toEqual({ mode: 'available', version: '0.9.1' })
    await lib.downloadUpdate()
    expect(resume()).toEqual({ mode: 'requested', version: '0.9.1' })
    updater.emit('download-progress', { percent: 30 })
    expect(resume()).toEqual({ mode: 'downloading', version: '0.9.1', percent: 30 })
    updater.emit('update-downloaded', { version: '0.9.1' })
    expect(resume()).toEqual({ mode: 'preparing', version: '0.9.1' })
    squirrel.emit('update-downloaded')
    expect(resume()).toEqual({ mode: 'ready', version: '0.9.1' })
    // 새 창이 시작하면서 다시 확인해도 이미 받은 것을 다시 받으라고 하지 않는다
    updater.emit('update-available', { version: '0.9.1' })
    expect(resume()).toEqual({ mode: 'ready', version: '0.9.1' })
  })

  it('창이 없는 동안 끊긴 다운로드는 새 창이 알리고 다시 받을 수 있게 한다', async () => {
    const { window, close } = fakeWindow()
    openWindow(window)
    updater.emit('update-available', { version: '0.9.1' })
    close()
    updater.downloadUpdate.mockImplementation(() => Promise.reject(new Error('net::ERR_FAILED')))
    await expect(lib.downloadUpdate()).rejects.toThrow()

    lib.initAutoUpdate(fakeWindow().window, vi.fn())
    expect(lib.takeUpdateState()).toEqual({
      banner: { mode: 'available', version: '0.9.1' },
      missedFailure: 'download'
    })
  })

  // 창을 만든 뒤 렌더러가 뜨기까지 사이에 보낸 이벤트는 받는 쪽이 없다
  it('렌더러가 듣기 전의 이벤트는 보내지 않고 상태로 전한다', () => {
    openWindow(fakeWindow().window)
    const { window, sent } = fakeWindow()
    lib.initAutoUpdate(window, vi.fn())

    updater.emit('update-available', { version: '0.9.1' })

    expect(sent).toEqual([])
    expect(lib.takeUpdateState().banner).toEqual({ mode: 'available', version: '0.9.1' })
  })

  it('새로고침하는 동안 난 실패는 다시 뜬 렌더러가 알린다', () => {
    setPlatform('darwin')
    const { window, sent } = fakeWindow()
    openWindow(window)
    const navigate = (isMainFrame: boolean, isSameDocument: boolean): void => {
      const contents = window.webContents as unknown as EventEmitter
      contents.emit('did-start-navigation', { isMainFrame, isSameDocument })
    }
    updater.emit('update-downloaded', { version: '0.9.1' })
    // 문서 안의 이동이나 하위 프레임의 이동으로는 렌더러가 바뀌지 않는다
    navigate(true, true)
    navigate(false, false)
    updater.emit('update-available', { version: '0.9.1' })
    expect(sent).toHaveLength(2)

    navigate(true, false)
    squirrel.emit('error', new Error('Could not locate update bundle'))

    expect(sent).toHaveLength(2)
    expect(lib.takeUpdateState()).toEqual({
      banner: { mode: 'available', version: '0.9.1' },
      missedFailure: 'install'
    })
  })
})

describe('isNewer', () => {
  it('각 자리를 숫자로 비교한다', () => {
    expect(isNewer('0.11.0', '0.9.9')).toBe(true)
    expect(isNewer('0.9.9', '0.11.0')).toBe(false)
    expect(isNewer('1.0.0', '1.0.0')).toBe(false)
  })

  it('v 접두사와 생략된 자리를 받아들인다', () => {
    expect(isNewer('v1.2.0', '1.2')).toBe(false)
    expect(isNewer('v1.2.1', '1.2')).toBe(true)
  })

  // 거꾸로 보면 프리릴리스에서 확인할 때 정식 릴리스가 나와 있어도 최신 버전이라고 답한다
  it('정식 릴리스는 같은 버전의 프리릴리스보다 높다', () => {
    expect(isNewer('1.0.0', '1.0.0-beta.1')).toBe(true)
    expect(isNewer('1.0.0-beta.1', '1.0.0')).toBe(false)
  })

  it('프리릴리스라도 앞자리가 높으면 새 버전이다', () => {
    expect(isNewer('1.0.1-beta.1', '1.0.0')).toBe(true)
    expect(isNewer('1.0.0', '1.0.1-beta.1')).toBe(false)
  })

  // https://semver.org/#spec-item-11 이 드는 순서 그대로다
  it('프리릴리스끼리는 semver 순서를 따른다', () => {
    const ascending = [
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0'
    ]
    ascending.forEach((version, i) => {
      ascending.forEach((other, j) => {
        expect(isNewer(version, other), `${version} > ${other}`).toBe(i > j)
      })
    })
  })

  // 2^53 을 넘으면 Number 로는 이웃한 값이 같아진다
  it('큰 숫자도 정확히 비교한다', () => {
    expect(isNewer('1.0.0-9007199254740993', '1.0.0-9007199254740992')).toBe(true)
    expect(isNewer('1.0.0-9007199254740992', '1.0.0-9007199254740993')).toBe(false)
    expect(isNewer('1.0.0-9007199254740993.2', '1.0.0-9007199254740992.1')).toBe(true)
    expect(isNewer('1.0.0-10000000000000000', '1.0.0-9999999999999999')).toBe(true)
    expect(isNewer('1.9007199254740993.0', '1.9007199254740992.0')).toBe(true)
    expect(isNewer('1.9007199254740992.0', '1.9007199254740993.0')).toBe(false)
  })

  it('숫자 앞의 0은 크기에 영향을 주지 않는다', () => {
    expect(isNewer('1.0.0-beta.002', '1.0.0-beta.10')).toBe(false)
    expect(isNewer('1.0.0-beta.010', '1.0.0-beta.2')).toBe(true)
    expect(isNewer('1.0.0-beta.01', '1.0.0-beta.1')).toBe(false)
    expect(isNewer('1.0.0-beta.1', '1.0.0-beta.01')).toBe(false)
    expect(isNewer('1.0.0-beta.01.2', '1.0.0-beta.1.1')).toBe(true)
    expect(isNewer('1.02.0', '1.2.0')).toBe(false)
  })

  it('빌드 메타데이터는 순서에 영향을 주지 않는다', () => {
    expect(isNewer('1.0.0+build.2', '1.0.0+build.1')).toBe(false)
    expect(isNewer('1.0.0+build-1', '1.0.0')).toBe(false)
    expect(isNewer('1.0.0', '1.0.0-rc.1+build.9')).toBe(true)
  })
})
