import { describe, expect, it } from 'vitest'
import { escapeTarget } from './escape'

const nothing = { overlayOpen: false, settingsOpen: false, inFilledFilter: false }

describe('escapeTarget', () => {
  it('설정만 열려 있으면 설정을 닫는다', () => {
    expect(escapeTarget({ ...nothing, settingsOpen: true })).toBe('settings')
  })

  it('설정 위에 팔레트나 삭제 확인이 떠 있으면 그것만 닫는다', () => {
    expect(escapeTarget({ ...nothing, settingsOpen: true, overlayOpen: true })).toBe('overlay')
  })

  it('글이 든 사이드바 검색창에서는 글만 지워지고 설정은 남는다', () => {
    expect(escapeTarget({ ...nothing, settingsOpen: true, inFilledFilter: true })).toBeNull()
  })

  it('검색창에 글이 있어도 위에 뜬 것은 닫는다', () => {
    expect(escapeTarget({ ...nothing, overlayOpen: true, inFilledFilter: true })).toBe('overlay')
  })

  it('닫을 것이 없으면 아무것도 하지 않는다', () => {
    expect(escapeTarget(nothing)).toBeNull()
  })
})
