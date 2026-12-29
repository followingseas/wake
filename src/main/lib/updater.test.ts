import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Updater from './updater'

vi.mock('electron', () => ({ app: { isPackaged: false, getVersion: () => '0.9.0' } }))
vi.mock('electron-updater', () => ({ autoUpdater: { checkForUpdates: vi.fn() } }))

const checkForUpdates = vi.mocked(autoUpdater.checkForUpdates)
const fetchMock = vi.fn<typeof fetch>()

// 조회 결과를 모듈이 캐시하므로 테스트마다 새로 읽는다
let lib: typeof Updater

beforeEach(async () => {
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  Object.assign(app, { isPackaged: false })
  vi.resetModules()
  lib = await import('./updater')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fetchMock.mockReset()
  checkForUpdates.mockReset()
})

describe('currentVersion', () => {
  // 설정 창은 열릴 때마다 버전을 묻는다. 그때마다 업데이트 확인이 돌면 안 된다
  it('네트워크 요청 없이 설치된 버전을 돌려준다', () => {
    // 개발용 버전을 지정한 셸에서 돌려도 결과가 같아야 한다
    vi.stubEnv('CHV_FAKE_VERSION', undefined)

    expect(lib.currentVersion()).toBe('0.9.0')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(checkForUpdates).not.toHaveBeenCalled()
  })

  it('개발용으로 지정한 버전이 있으면 그것을 쓴다', () => {
    vi.stubEnv('CHV_FAKE_VERSION', '0.1.0')

    expect(lib.currentVersion()).toBe('0.1.0')
  })

  it('패키지 앱은 개발용 버전을 무시한다', () => {
    vi.stubEnv('CHV_FAKE_VERSION', '0.1.0')
    Object.assign(app, { isPackaged: true })

    expect(lib.currentVersion()).toBe('0.9.0')
  })
})

describe('checkForUpdate', () => {
  const release = (): Response =>
    Response.json({ tag_name: 'v0.9.1', html_url: 'https://example.test/v0.9.1' })

  it('새 릴리스가 있으면 릴리스 페이지로 안내한다', async () => {
    vi.stubEnv('CHV_FAKE_VERSION', undefined)
    fetchMock.mockResolvedValue(release())

    expect(await lib.checkForUpdate()).toEqual({
      currentVersion: '0.9.0',
      latestVersion: '0.9.1',
      hasUpdate: true,
      url: 'https://example.test/v0.9.1',
      auto: false
    })
  })

  it('서버에 닿지 못하면 네트워크 실패로 구분한다', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))

    expect(await lib.checkForUpdate()).toMatchObject({ latestVersion: null, error: 'network' })
  })

  it('본문을 받다가 끊겨도 네트워크 실패로 구분한다', async () => {
    const body = new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) })
    fetchMock.mockResolvedValue(new Response(body))

    expect(await lib.checkForUpdate()).toMatchObject({ latestVersion: null, error: 'network' })
  })

  it.each([
    ['요청 한도 초과', () => new Response('{}', { status: 403 })],
    ['릴리스 없음', () => new Response('{}', { status: 404 })],
    ['태그가 없는 응답', () => Response.json({})],
    ['JSON 이 아닌 응답', () => new Response('<html>')]
  ])('%s 은 서버 쪽 실패로 구분한다', async (_name, response) => {
    fetchMock.mockResolvedValue(response())

    expect(await lib.checkForUpdate()).toMatchObject({ latestVersion: null, error: 'server' })
  })

  it('성공한 조회는 캐시하고, force 면 다시 조회한다', async () => {
    fetchMock.mockImplementation(async () => release())

    await lib.checkForUpdate()
    await lib.checkForUpdate()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await lib.checkForUpdate(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('실패는 캐시하지 않아 다음 확인에서 다시 조회한다', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(release())

    await lib.checkForUpdate()

    expect(await lib.checkForUpdate()).toMatchObject({ latestVersion: '0.9.1' })
  })

  it('자동 업데이트를 쓸 수 있으면 릴리스를 따로 조회하지 않는다', async () => {
    Object.assign(app, { isPackaged: true })
    checkForUpdates.mockRejectedValue(new Error('net::ERR_INTERNET_DISCONNECTED'))

    expect(await lib.checkForUpdate()).toMatchObject({ auto: true, error: 'network' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  // 풀어서 실행한 AppImage 처럼 패키지 앱이어도 스스로 업데이트하지 못하면 electron-updater 가 null 을 준다
  it('패키지 앱이 자동 업데이트를 못 쓰면 릴리스 페이지로 안내한다', async () => {
    Object.assign(app, { isPackaged: true })
    checkForUpdates.mockResolvedValue(null)
    fetchMock.mockResolvedValue(release())

    expect(await lib.checkForUpdate()).toMatchObject({ hasUpdate: true, auto: false })
  })
})
