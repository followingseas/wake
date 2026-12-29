import { EventEmitter } from 'events'
import type { BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { checkViaAutoUpdater, downloadUpdate, initAutoUpdate, isNewer } from './autoUpdate'

vi.mock('electron', () => ({ app: { isPackaged: true, getVersion: () => '0.9.0' } }))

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
function fakeWindow(destroyed = false): { window: BrowserWindow; sent: unknown[] } {
  const sent: unknown[] = []
  const window = {
    isDestroyed: () => destroyed,
    webContents: {
      send: (channel: string, payload: unknown) => {
        if (channel === 'update:event') sent.push(payload)
      }
    }
  }
  return { window: window as unknown as BrowserWindow, sent }
}

const updater = autoUpdater as unknown as EventEmitter & {
  autoDownload: boolean
  checkForUpdates: ReturnType<typeof vi.fn>
  downloadUpdate: ReturnType<typeof vi.fn>
}

beforeEach(() => {
  updater.removeAllListeners()
  updater.autoDownload = true
  vi.clearAllMocks()
  updater.downloadUpdate.mockImplementation(() => Promise.resolve([]))
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('initAutoUpdate', () => {
  it('새 버전을 찾으면 다운로드하지 않고 확인 이벤트를 보낸다', () => {
    const { window, sent } = fakeWindow()
    initAutoUpdate(window)

    updater.emit('update-available', { version: '0.9.1' })

    expect(sent).toEqual([{ type: 'available', version: '0.9.1' }])
    expect(updater.downloadUpdate).not.toHaveBeenCalled()
  })

  it('autoDownload 를 꺼서 라이브러리가 스스로 받지 않게 한다', () => {
    initAutoUpdate(fakeWindow().window)

    expect(updater.autoDownload).toBe(false)
  })

  it('진행률은 설치된 버전이 아니라 받고 있는 버전을 알린다', () => {
    const { window, sent } = fakeWindow()
    initAutoUpdate(window)

    updater.emit('update-available', { version: '0.9.1' })
    updater.emit('download-progress', { percent: 41.6 })

    expect(sent.at(-1)).toEqual({ type: 'downloading', version: '0.9.1', percent: 42 })
  })

  it('어느 버전을 받는지 모르면 진행률을 알리지 않는다', () => {
    const { window, sent } = fakeWindow()
    initAutoUpdate(window)

    updater.emit('download-progress', { percent: 30 })

    expect(sent).toEqual([])
  })

  it('다 받으면 설치 준비를 알린다', () => {
    const { window, sent } = fakeWindow()
    initAutoUpdate(window)

    updater.emit('update-downloaded', { version: '0.9.1' })

    expect(sent).toEqual([{ type: 'ready', version: '0.9.1' }])
  })

  it('오류를 렌더러까지 올린다', () => {
    const { window, sent } = fakeWindow()
    initAutoUpdate(window)

    // electron-updater 는 error 를 (에러, 스택) 두 인자로 발행한다
    updater.emit('error', new Error('ENOTFOUND'), 'stack')

    expect(sent).toEqual([{ type: 'error', message: 'ENOTFOUND' }])
  })

  it('창이 이미 닫혔으면 아무것도 보내지 않는다', () => {
    const { window, sent } = fakeWindow(true)
    initAutoUpdate(window)

    updater.emit('update-available', { version: '0.9.1' })

    expect(sent).toEqual([])
  })

  // autoUpdater 는 모듈 싱글턴이라, 창을 닫았다 다시 열면 리스너가 쌓이고 죽은 창의 클로저가 남는다
  it('창을 다시 열면 이전 창의 리스너를 남기지 않는다', () => {
    const first = fakeWindow()
    initAutoUpdate(first.window)
    const second = fakeWindow()
    initAutoUpdate(second.window)

    updater.emit('update-available', { version: '0.9.1' })

    expect(first.sent).toEqual([])
    expect(second.sent).toEqual([{ type: 'available', version: '0.9.1' }])
  })
})

describe('checkViaAutoUpdater', () => {
  it('새 버전이 있으면 알린다', async () => {
    updater.checkForUpdates.mockResolvedValue({ updateInfo: { version: '0.9.1' } })

    const info = await checkViaAutoUpdater()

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

    expect(await checkViaAutoUpdater()).toMatchObject({ latestVersion: null, error })
  })

  it('자동 업데이트를 못 쓰는 설치 방식이면 null 을 돌려준다', async () => {
    updater.checkForUpdates.mockResolvedValue(null)

    expect(await checkViaAutoUpdater()).toBeNull()
  })
})

describe('downloadUpdate', () => {
  it('라이브러리에 다운로드를 시작시킨다', async () => {
    await downloadUpdate()

    expect(updater.downloadUpdate).toHaveBeenCalledOnce()
  })

  // 취소는 electron-updater 가 'error' 이벤트를 내지 않는다. 여기서 삼키면 배너가 승인 상태에
  // 갇혀 다시 누를 수도 없다
  it('실패를 삼키지 않고 호출자에게 올린다', async () => {
    updater.downloadUpdate.mockImplementation(() => Promise.reject(new Error('cancelled')))

    await expect(downloadUpdate()).rejects.toThrow('cancelled')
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
