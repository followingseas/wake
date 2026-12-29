import {
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject
} from 'react'
import type { AppSettings, TerminalOption, UpdateInfo } from '../../../shared/types'
import { usePrefs } from '../prefs'

interface Props {
  /** 고른 섹션 버튼. 설정을 열거나 다시 부르면 포커스가 여기로 온다 */
  focusRef: RefObject<HTMLButtonElement | null>
  onClose: () => void
}

function Toggle({
  checked,
  onChange,
  label,
  hint
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  hint?: string
}): ReactElement {
  return (
    <label className="toggle-row">
      <span className="toggle-row__text">
        <span className="toggle-row__label">{label}</span>
        {hint && <span className="toggle-row__hint">{hint}</span>}
      </span>
      <span className={`toggle${checked ? ' is-on' : ''}`}>
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className="toggle__knob" />
      </span>
    </label>
  )
}

function Segmented<T extends string>({
  value,
  options,
  onChange
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
}): ReactElement {
  return (
    <div className="segmented" role="group">
      {options.map((option) => (
        <button
          key={option.value}
          aria-pressed={option.value === value}
          className={`segmented__item${option.value === value ? ' is-active' : ''}`}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section className="settings-section">
      <h2>{title}</h2>
      {children}
    </section>
  )
}

type UpdateState =
  | { phase: 'idle' }
  | { phase: 'checking' }
  | { phase: 'done'; info: UpdateInfo }
  | { phase: 'failed' }
  /** 서버가 최신 버전을 알려주지 못했다. 네트워크를 고쳐도 풀리지 않으므로 직접 확인할 길을 준다 */
  | { phase: 'unavailable'; url: string }

const SECTIONS = ['general', 'terminal', 'viewer'] as const
type SectionId = (typeof SECTIONS)[number]

/** 대화 영역 자리에 뜨는 설정 화면. 모달이 아니라서 사이드바와 상단 바는 그대로 쓸 수 있다 */
export function SettingsPane({ focusRef, onClose }: Props): ReactElement {
  const { t, settings, updateSettings } = usePrefs()
  const [section, setSection] = useState<SectionId>('general')
  const [terminals, setTerminals] = useState<TerminalOption[]>([])
  const [version, setVersion] = useState<string | null>(null)
  const [updateState, setUpdateState] = useState<UpdateState>({ phase: 'idle' })

  useEffect(() => {
    window.api.getSettings().then((info) => setTerminals(info.terminals))
    window.api.getVersion().then(setVersion)
  }, [])

  const paneRef = useRef<HTMLElement>(null)
  // 첫 렌더에서 잡아야 한다. 페인이 뜨면 대화가 가려져 그 안에 있던 포커스가 풀린다
  const [opener] = useState(() => document.activeElement)
  useEffect(() => {
    const pane = paneRef.current
    focusRef.current?.focus()
    return () => {
      // 사이드바에서 세션을 골라 닫혔으면 포커스는 이미 거기 있다. 페인 안에 있던 포커스만 돌려준다
      const active = document.activeElement
      if (active !== document.body && !pane?.contains(active)) return
      // 대화를 읽던 자리에서 스크롤이 움직이면 안 된다
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true })
    }
  }, [focusRef, opener])

  const set = (partial: Partial<AppSettings>): void => {
    updateSettings(partial)
  }

  const checkNow = async (): Promise<void> => {
    setUpdateState({ phase: 'checking' })
    try {
      const info = await window.api.checkForUpdate(true)
      setVersion(info.currentVersion)
      if (info.error === 'server') setUpdateState({ phase: 'unavailable', url: info.url })
      else if (info.error) setUpdateState({ phase: 'failed' })
      else setUpdateState({ phase: 'done', info })
    } catch {
      setUpdateState({ phase: 'failed' })
    }
  }

  const defaultTerminalLabel = terminals[0]?.label ?? ''

  return (
    <main className="settings-pane" ref={paneRef} aria-labelledby="settings-title">
      <header className="settings-pane__header">
        <h1 id="settings-title">{t('settings.title')}</h1>
        <button className="btn" onClick={onClose}>
          {t('common.close')}
        </button>
      </header>
      <div className="settings-pane__body">
        <nav className="settings-nav" aria-labelledby="settings-title">
          {SECTIONS.map((id) => (
            <button
              key={id}
              ref={id === section ? focusRef : undefined}
              className={`settings-nav__item${id === section ? ' is-active' : ''}`}
              aria-current={id === section ? 'true' : undefined}
              onClick={() => setSection(id)}
            >
              {t(`settings.${id}`)}
            </button>
          ))}
        </nav>
        {/* key 로 새로 만들어 섹션을 바꾸면 맨 위부터 보인다 */}
        <div className="settings-pane__content" key={section}>
          {section === 'general' && (
            <>
              <Section title={t('settings.general')}>
                <div className="settings-field">
                  <span className="settings-field__label">{t('settings.language')}</span>
                  <Segmented
                    value={settings.language}
                    options={[
                      { value: 'auto', label: t('settings.language.auto') },
                      { value: 'ko', label: '한국어' },
                      { value: 'en', label: 'English' }
                    ]}
                    onChange={(language) => set({ language })}
                  />
                </div>
              </Section>
              <Section title={t('settings.updates')}>
                <Toggle
                  checked={settings.checkUpdatesOnLaunch}
                  onChange={(checkUpdatesOnLaunch) => set({ checkUpdatesOnLaunch })}
                  label={t('settings.checkOnLaunch')}
                />
                <div className="settings-update">
                  <span className="settings-update__version">
                    {t('settings.currentVersion')}: v{version ?? '…'}
                  </span>
                  {updateState.phase === 'done' && updateState.info.hasUpdate && (
                    <button
                      className="settings-update__link"
                      onClick={() => window.api.openExternal(updateState.info.url)}
                    >
                      {t('settings.updateAvailable', { v: `v${updateState.info.latestVersion}` })}
                    </button>
                  )}
                  {updateState.phase === 'done' && !updateState.info.hasUpdate && (
                    <span className="settings-update__status">{t('settings.upToDate')}</span>
                  )}
                  {updateState.phase === 'failed' && (
                    <span className="settings-update__status">{t('settings.checkFailed')}</span>
                  )}
                  {updateState.phase === 'unavailable' && (
                    <>
                      <span className="settings-update__status">
                        {t('settings.checkUnavailable')}
                      </span>
                      <button
                        className="settings-update__link"
                        onClick={() => window.api.openExternal(updateState.url)}
                      >
                        {t('settings.openReleases')}
                      </button>
                    </>
                  )}
                  <button
                    className="btn"
                    onClick={checkNow}
                    disabled={updateState.phase === 'checking'}
                  >
                    {updateState.phase === 'checking'
                      ? t('settings.checking')
                      : t('settings.checkNow')}
                  </button>
                </div>
              </Section>
            </>
          )}
          {section === 'terminal' && (
            <Section title={t('settings.terminal')}>
              <p className="settings-section__hint">{t('settings.terminal.hint')}</p>
              <ul className="settings-options">
                <li>
                  <label className="settings-option">
                    <input
                      type="radio"
                      name="terminal"
                      checked={settings.terminal === 'auto'}
                      onChange={() => set({ terminal: 'auto' })}
                    />
                    <span className="settings-option__label">{t('settings.terminal.auto')}</span>
                    <span className="settings-option__desc">
                      {t('settings.terminal.autoDesc', { name: defaultTerminalLabel })}
                    </span>
                  </label>
                </li>
                {terminals.map((terminal) => (
                  <li key={terminal.id}>
                    <label className="settings-option">
                      <input
                        type="radio"
                        name="terminal"
                        checked={settings.terminal === terminal.id}
                        onChange={() => set({ terminal: terminal.id })}
                      />
                      <span className="settings-option__label">{terminal.label}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {section === 'viewer' && (
            <Section title={t('settings.viewer')}>
              <div className="settings-field">
                <span className="settings-field__label">{t('settings.fontScale')}</span>
                <Segmented
                  value={settings.fontScale}
                  options={[
                    { value: 'small', label: t('settings.fontScale.small') },
                    { value: 'normal', label: t('settings.fontScale.normal') },
                    { value: 'large', label: t('settings.fontScale.large') }
                  ]}
                  onChange={(fontScale) => set({ fontScale })}
                />
              </div>
              <Toggle
                checked={settings.expandThinking}
                onChange={(expandThinking) => set({ expandThinking })}
                label={t('settings.expandThinking')}
                hint={t('settings.expandThinking.hint')}
              />
              <Toggle
                checked={settings.showMeta}
                onChange={(showMeta) => set({ showMeta })}
                label={t('settings.showMeta')}
                hint={t('settings.showMeta.hint')}
              />
              <Toggle
                checked={settings.showAgentSessions}
                onChange={(showAgentSessions) => set({ showAgentSessions })}
                label={t('settings.showAgentSessions')}
                hint={t('settings.showAgentSessions.hint')}
              />
            </Section>
          )}
        </div>
      </div>
    </main>
  )
}
