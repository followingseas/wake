import { app } from 'electron'
import type { UpdateCheckError, UpdateInfo } from '../../shared/types'
import { checkViaAutoUpdater, isAutoUpdateSupported, isNewer } from './autoUpdate'

// dev 모드 등 electron-updater를 못 쓰는 환경의 legacy 확인 경로 (다운로드 링크 안내만)
const LATEST_RELEASE_API = 'https://api.github.com/repos/followingseas/wake/releases/latest'
const RELEASES_PAGE = 'https://github.com/followingseas/wake/releases/latest'

let cached: UpdateInfo | null = null

/** 지금 버전만 알면 될 때 쓴다. 업데이트 확인과 달리 네트워크를 쓰지 않는다 */
export function currentVersion(): string {
  if (app.isPackaged) return app.getVersion()
  // CHV_FAKE_VERSION: 개발 중 업데이트 안내를 띄워 볼 때 쓰는 가짜 버전
  return process.env.CHV_FAKE_VERSION ?? app.getVersion()
}

/** 자동 업데이트를 쓸 수 있으면 그쪽으로, 아니면 릴리스 페이지로 안내할 정보를 조회한다 */
export async function checkForUpdate(force = false): Promise<UpdateInfo> {
  const info = isAutoUpdateSupported() ? await checkViaAutoUpdater() : null
  return info ?? checkLatestRelease(force)
}

async function checkLatestRelease(force: boolean): Promise<UpdateInfo> {
  if (cached && !force) return cached

  const installed = currentVersion()
  const failed = (error: UpdateCheckError): UpdateInfo => ({
    currentVersion: installed,
    latestVersion: null,
    hasUpdate: false,
    url: RELEASES_PAGE,
    auto: false,
    error
  })

  let response: Response
  let body: string
  try {
    response = await fetch(LATEST_RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'wake-app' },
      signal: AbortSignal.timeout(5000)
    })
    // 본문을 받다가 끊기거나 시간이 지나도 여기서 걸린다
    body = await response.text()
  } catch (error) {
    console.error('[update] 릴리스 조회 실패', error)
    return failed('network')
  }

  try {
    // 요청 한도를 넘으면 403 이나 429 가 온다
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const release = JSON.parse(body) as { tag_name?: string; html_url?: string }
    if (typeof release.tag_name !== 'string') throw new Error('tag_name 이 없다')

    const latestVersion = release.tag_name.replace(/^v/, '')
    cached = {
      currentVersion: installed,
      latestVersion,
      hasUpdate: isNewer(latestVersion, installed),
      url: release.html_url ?? RELEASES_PAGE,
      auto: false
    }
    return cached
  } catch (error) {
    console.error('[update] 릴리스 응답을 쓸 수 없다', error)
    return failed('server')
  }
}
