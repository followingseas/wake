import { app } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { currentVersion } from './updater'

vi.mock('electron', () => ({ app: { isPackaged: false, getVersion: () => '0.9.0' } }))
vi.mock('electron-updater', () => ({ autoUpdater: {} }))

afterEach(() => {
  Object.assign(app, { isPackaged: false })
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('currentVersion', () => {
  // 설정 창은 열릴 때마다 버전을 묻는다. 그때마다 업데이트 확인이 돌면 안 된다
  it('네트워크 요청 없이 설치된 버전을 돌려준다', () => {
    // 개발용 버전을 지정한 셸에서 돌려도 결과가 같아야 한다
    vi.stubEnv('CHV_FAKE_VERSION', undefined)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    expect(currentVersion()).toBe('0.9.0')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('개발용으로 지정한 버전이 있으면 그것을 쓴다', () => {
    vi.stubEnv('CHV_FAKE_VERSION', '0.1.0')

    expect(currentVersion()).toBe('0.1.0')
  })

  it('패키지 앱은 개발용 버전을 무시한다', () => {
    vi.stubEnv('CHV_FAKE_VERSION', '0.1.0')
    Object.assign(app, { isPackaged: true })

    expect(currentVersion()).toBe('0.9.0')
  })
})
