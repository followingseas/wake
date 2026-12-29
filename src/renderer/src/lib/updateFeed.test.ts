import { describe, expect, it } from 'vitest'
import type { UpdateEvent } from '../../../shared/types'
import { nextBanner, type UpdateBannerState } from '../../../shared/updateBanner'
import { createUpdateFeed } from './updateFeed'

const failure: UpdateEvent = { type: 'error', stage: 'install', message: 'x' }

describe('createUpdateFeed', () => {
  // 바로 처리하면 실패는 사라지고, 뒤늦게 이어받은 "설치 준비 중"에 배너가 갇힌다
  it('상태보다 먼저 온 이벤트는 상태를 이어받은 다음에 처리한다', () => {
    let banner: UpdateBannerState | null = null
    const feed = createUpdateFeed((event) => {
      banner = nextBanner(banner, event)
    })

    feed.push(failure)
    expect(banner).toBeNull()
    banner = { mode: 'preparing', version: '0.9.1' }
    feed.open()

    expect(banner).toEqual({ mode: 'available', version: '0.9.1' })
  })

  it('모아 둔 이벤트는 순서대로 한 번만 처리하고, 그 뒤로는 바로 처리한다', () => {
    const handled: UpdateEvent[] = []
    const feed = createUpdateFeed((event) => handled.push(event))
    const preparing: UpdateEvent = { type: 'preparing', version: '0.9.1' }
    const ready: UpdateEvent = { type: 'ready', version: '0.9.1' }

    feed.push(preparing)
    feed.push(failure)
    feed.open()
    feed.open()
    feed.push(ready)

    expect(handled).toEqual([preparing, failure, ready])
  })
})
