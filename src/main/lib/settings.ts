import { createHash } from 'crypto'
import {
  accessSync,
  chmodSync,
  constants,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { basename, dirname, isAbsolute, join, sep } from 'path'
import { app } from 'electron'
import { SIDEBAR_SORTS } from '../../shared/sidebarSort'
import type { AppSettings } from '../../shared/types'

const DEFAULT_SETTINGS: AppSettings = {
  terminal: 'auto',
  language: 'auto',
  fontScale: 'normal',
  expandThinking: false,
  showMeta: true,
  showAgentSessions: false,
  sidebarSort: 'recent',
  checkUpdatesOnLaunch: true
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

function pick<T>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}

/** 모르는 값과 빠진 값만 기본값으로 채운다 */
function normalize(raw: Record<string, unknown>): AppSettings {
  return {
    terminal: typeof raw.terminal === 'string' ? raw.terminal : DEFAULT_SETTINGS.terminal,
    language: pick(raw.language, ['auto', 'ko', 'en'] as const, DEFAULT_SETTINGS.language),
    fontScale: pick(
      raw.fontScale,
      ['small', 'normal', 'large'] as const,
      DEFAULT_SETTINGS.fontScale
    ),
    expandThinking:
      typeof raw.expandThinking === 'boolean'
        ? raw.expandThinking
        : DEFAULT_SETTINGS.expandThinking,
    showMeta: typeof raw.showMeta === 'boolean' ? raw.showMeta : DEFAULT_SETTINGS.showMeta,
    showAgentSessions:
      typeof raw.showAgentSessions === 'boolean'
        ? raw.showAgentSessions
        : DEFAULT_SETTINGS.showAgentSessions,
    sidebarSort: pick(raw.sidebarSort, SIDEBAR_SORTS, DEFAULT_SETTINGS.sidebarSort),
    checkUpdatesOnLaunch:
      typeof raw.checkUpdatesOnLaunch === 'boolean'
        ? raw.checkUpdatesOnLaunch
        : DEFAULT_SETTINGS.checkUpdatesOnLaunch
  }
}

function parse(bytes: Buffer): Record<string, unknown> {
  const raw: unknown = JSON.parse(bytes.toString('utf8'))
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError('설정 파일의 최상위 값이 객체가 아니다')
  }
  return raw as Record<string, unknown>
}

type SettingsRead = { settings: AppSettings } & (
  | { problem: null }
  | { problem: 'corrupt'; bytes: Buffer }
  | { problem: 'unreadable'; error: unknown }
)

/** 읽기만 한다. 깨진 파일도 그대로 두고, 덮어쓰기 직전에 saveSettings 가 보관한다 */
export function readSettings(): SettingsRead {
  const path = settingsPath()
  let bytes: Buffer
  try {
    bytes = readFileSync(path)
  } catch (error) {
    const settings = { ...DEFAULT_SETTINGS }
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error('[settings] 설정을 읽지 못해 기본값을 쓴다', error)
      return { settings, problem: 'unreadable', error }
    }
    // 첫 실행이면 파일이 없는 게 정상이다. 링크만 남아 있으면 첫 실행이 아니므로 흔적을 남긴다
    if (lstatSync(path, { throwIfNoEntry: false })) {
      console.error('[settings] 설정 링크가 가리키는 파일이 없어 기본값을 쓴다', error)
    }
    return { settings, problem: null }
  }
  try {
    return { settings: normalize(parse(bytes)), problem: null }
  } catch (error) {
    console.error('[settings] 설정 파일이 깨져 기본값을 쓴다', error)
    return { settings: { ...DEFAULT_SETTINGS }, problem: 'corrupt', bytes }
  }
}

export function loadSettings(): AppSettings {
  return readSettings().settings
}

/**
 * 저장하지 못하면 던진다. 그때 디스크의 설정 파일은 부르기 전 그대로다.
 * 앱 둘이 같은 순간에 저장하면 나중 것만 남을 수 있다. 파일이 깨지지는 않는다.
 */
export function saveSettings(partial: Partial<AppSettings>): AppSettings {
  const current = readSettings()
  // 지금 값을 모르는 채로 쓰면 읽지 못했을 뿐인 설정이 기본값으로 덮인다
  if (current.problem === 'unreadable') throw current.error

  const next = normalize({ ...current.settings, ...partial })
  const path = settingsPath()
  mkdirSync(dirname(path), { recursive: true })
  if (current.problem === 'corrupt') keepCorrupt(path, current.bytes)
  replaceFile(followLink(path), JSON.stringify(next, null, 2))
  return next
}

/** 이름을 내용에서 뽑아, 저장이 거듭 실패해도 같은 파일의 보관본이 쌓이지 않는다 */
function keepCorrupt(path: string, bytes: Buffer): void {
  // 잠긴 원본은 어차피 바꾸지 못한다. 먼저 멈추지 않으면 잠긴 보관본이 남아 잠금을 풀어도 저장이 막힌다
  accessSync(path, constants.W_OK)
  const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 12)
  const kept = join(dirname(path), `settings.corrupt-${digest}.json`)
  replaceFile(kept, bytes, statSync(path).mode)
  console.error('[settings] 깨진 설정 파일을 보관했다', kept)
}

/**
 * 링크에 대고 이름을 바꾸면 링크가 일반 파일로 바뀐다. 가리키는 파일이 아직 없어도 그 자리를 준다.
 * 폴더도 링크일 수 있어 '..' 을 문자열로 접으면 다른 곳이 나온다. 폴더의 실제 위치는 OS 에 묻는다.
 */
function followLink(path: string): string {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return path
  const link = readlinkSync(path)
  const target = isAbsolute(link) ? link : `${dirname(path)}${sep}${link}`
  return followLink(join(realpathSync.native(dirname(target)), basename(target)))
}

/**
 * 임시 파일에 다 쓴 뒤 이름을 바꿔 끼운다. 도중에 죽거나 디스크가 가득 차도 path 에는
 * 이전 내용이나 새 내용 가운데 하나가 온전하게 남는다.
 */
function replaceFile(path: string, data: string | Buffer, newFileMode?: number): void {
  const existing = statSync(path, { throwIfNoEntry: false })
  const from = existing?.mode ?? newFileMode
  const mode = from === undefined ? undefined : from & 0o777
  // 이름 바꾸기는 파일 권한을 보지 않는다. 읽기 전용으로 잠가 둔 파일이면 여기서 멈춘다
  if (existing) accessSync(path, constants.W_OK)
  // 앱이 둘 떠 있어도 서로의 임시 파일을 건드리지 않도록 pid 를 붙인다
  const temporary = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(temporary, data, { mode, flush: true })
    // 만들 때 주는 mode 는 umask 에 깎이므로 다시 맞춘다
    if (mode !== undefined) chmodSync(temporary, mode)
    renameWithRetry(temporary, path)
  } catch (error) {
    try {
      rmSync(temporary, { force: true })
    } catch {
      // 치우지 못한 임시 파일보다 저장이 왜 실패했는지가 중요하다
    }
    throw error
  }
}

/** Windows 에서는 백신이나 색인 서비스가 파일을 잡고 있는 동안 이름을 바꿀 수 없다. 대개 금방 풀린다 */
function renameWithRetry(from: string, to: string): void {
  for (const delay of [20, 40, 80, 160]) {
    try {
      renameSync(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? ''
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw error
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay)
  }
  renameSync(from, to)
}
