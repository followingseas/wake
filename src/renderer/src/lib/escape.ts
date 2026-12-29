export interface EscapeState {
  searchOpen: boolean
  deleteOpen: boolean
  settingsOpen: boolean
  /** ESC 를 누른 자리가 글이 든 사이드바 검색창이다 */
  inFilledFilter: boolean
}

/**
 * ESC 한 번에 맨 위 것 하나만 닫는다. 설정은 모달이 아니라서 열어 둔 채 검색 팔레트나 삭제
 * 확인을 띄울 수 있고, 그때 설정까지 닫히면 하던 일을 잃는다.
 * 삭제 확인을 연 채로도 ⌘K 가 들으므로 둘이 함께 뜰 수 있고, 팔레트가 위에 그려진다.
 * 글이 든 검색창에서는 브라우저가 ESC 로 글을 지우므로 화면은 그대로 둔다.
 */
export function escapeTarget(state: EscapeState): 'search' | 'delete' | 'settings' | null {
  if (state.searchOpen) return 'search'
  if (state.deleteOpen) return 'delete'
  if (!state.settingsOpen || state.inFilledFilter) return null
  return 'settings'
}
