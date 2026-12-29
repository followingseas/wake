import type { UpdateEvent } from '../../../shared/types'

export interface UpdateFeed {
  push: (event: UpdateEvent) => void
  /** 상태를 이어받은 다음에 부른다. 그동안 온 이벤트를 순서대로 처리하고, 이후로는 바로 처리한다 */
  open: () => void
}

/**
 * 상태 조회의 응답과 그 뒤에 보낸 이벤트는 도착 순서가 정해져 있지 않다. 먼저 온 이벤트를 바로
 * 처리하면 뒤늦은 응답이 더 새로운 단계를 덮으므로, 응답을 적용할 때까지 모아 둔다
 */
export function createUpdateFeed(handle: (event: UpdateEvent) => void): UpdateFeed {
  let waiting: UpdateEvent[] | null = []
  return {
    push: (event) => {
      if (waiting) waiting.push(event)
      else handle(event)
    },
    open: () => {
      const events = waiting ?? []
      waiting = null
      events.forEach(handle)
    }
  }
}
