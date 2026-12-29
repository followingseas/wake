import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettings } from '../../shared/types'
import { loadSettings, readSettings, saveSettings } from './settings'

// vi.mock 은 import 위로 끌어올려지므로 팩토리가 볼 값도 같이 끌어올려야 한다
const userData = vi.hoisted(() => ({ path: '' }))

// 디스크 부족이나 Windows의 파일 잠금은 실제로 만들기 어려워, 필요한 테스트에서만 실패를 끼워 넣는다
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  return {
    ...actual,
    readFileSync: vi.fn(actual.readFileSync),
    writeFileSync: vi.fn(actual.writeFileSync),
    renameSync: vi.fn(actual.renameSync)
  }
})

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name !== 'userData') throw new Error(`예상 밖의 경로 요청: ${name}`)
      return userData.path
    }
  }
}))

function settingsFile(): string {
  return join(userData.path, 'settings.json')
}

function writeRaw(raw: unknown): void {
  writeFileSync(settingsFile(), JSON.stringify(raw))
}

function readRaw(): Record<string, unknown> {
  return JSON.parse(readFileSync(settingsFile(), 'utf8'))
}

/** settings.json 말고 폴더에 남은 파일 */
function otherFiles(): string[] {
  return readdirSync(userData.path).filter((name) => name !== 'settings.json')
}

function systemError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: 끼워 넣은 실패`), { code })
}

/** 다음 쓰기가 앞부분만 쓰고 실패하게 한다 */
function failHalfway(code: string): void {
  const write = vi.mocked(writeFileSync).getMockImplementation()!
  vi.mocked(writeFileSync).mockImplementationOnce((path, data, options) => {
    write(path, String(data).slice(0, 5), options)
    throw systemError(code)
  })
}

let logged: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  userData.path = mkdtempSync(join(tmpdir(), 'wake-settings-'))
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.mocked(readFileSync).mockReset()
  vi.mocked(writeFileSync).mockReset()
  vi.mocked(renameSync).mockReset()
  logged.mockRestore()
  rmSync(userData.path, { recursive: true, force: true })
})

describe('sidebarSort 설정', () => {
  it('설정 파일이 없으면 최근 활동 순이다', () => {
    expect(loadSettings().sidebarSort).toBe('recent')
  })

  it('저장된 값을 읽는다', () => {
    writeRaw({ sidebarSort: 'name' })

    expect(loadSettings().sidebarSort).toBe('name')
  })

  it('모르는 값은 기본값으로 되돌린다', () => {
    writeRaw({ sidebarSort: 'size' })

    expect(loadSettings().sidebarSort).toBe('recent')
  })

  it('저장하면 다시 읽을 때 남아 있고 다른 설정은 건드리지 않는다', () => {
    writeRaw({ showAgentSessions: true })

    saveSettings({ sidebarSort: 'name' })

    expect(loadSettings()).toMatchObject({ sidebarSort: 'name', showAgentSessions: true })
  })
})

describe('설정 파일이 없을 때', () => {
  it('첫 실행은 기록 없이 기본값으로 시작한다', () => {
    expect(readSettings()).toMatchObject({ settings: { terminal: 'auto' }, problem: null })
    expect(logged).not.toHaveBeenCalled()
  })

  it('폴더가 아직 없어도 저장한다', () => {
    userData.path = join(userData.path, 'wake')

    saveSettings({ language: 'ko' })

    expect(readRaw()).toMatchObject({ language: 'ko', terminal: 'auto' })
  })
})

describe('일부 값만 틀리거나 빠진 설정 파일', () => {
  it('틀린 값만 기본값으로 바꾸고 나머지는 저장 뒤에도 남긴다', () => {
    writeRaw({ terminal: 'iterm', language: 'fr', fontScale: 3, showMeta: false })

    expect(readSettings()).toMatchObject({
      settings: { terminal: 'iterm', language: 'auto', fontScale: 'normal', showMeta: false },
      problem: null
    })

    saveSettings({ sidebarSort: 'name' })

    expect(readRaw()).toMatchObject({ terminal: 'iterm', showMeta: false, sidebarSort: 'name' })
    expect(otherFiles()).toEqual([])
  })

  it('항목이 적은 이전 버전의 파일을 그대로 이어 쓴다', () => {
    writeRaw({ terminal: 'iterm' })

    saveSettings({ fontScale: 'large' })

    expect(loadSettings()).toMatchObject({
      terminal: 'iterm',
      fontScale: 'large',
      checkUpdatesOnLaunch: true
    })
  })
})

describe('깨진 설정 파일', () => {
  const DAMAGED = {
    '쓰다 만 JSON': '{\n  "terminal": "iterm",\n  "langu',
    '빈 파일': '',
    null: 'null',
    배열: '[]',
    문자열: '"iterm"'
  }

  it.each(Object.entries(DAMAGED))('%s: 기본값을 쓰고 기록하되 파일은 두고 본다', (_, text) => {
    writeFileSync(settingsFile(), text)

    expect(readSettings()).toMatchObject({ settings: { terminal: 'auto' }, problem: 'corrupt' })
    expect(logged).toHaveBeenCalled()
    expect(readFileSync(settingsFile(), 'utf8')).toBe(text)
    expect(otherFiles()).toEqual([])
  })

  it.each(Object.entries(DAMAGED))('%s: 저장하면 원본을 옆에 보관한다', (_, text) => {
    writeFileSync(settingsFile(), text)

    saveSettings({ language: 'en' })

    expect(readSettings()).toMatchObject({ settings: { language: 'en' }, problem: null })
    const [kept, ...rest] = otherFiles()
    expect(rest).toEqual([])
    expect(kept).toMatch(/^settings\.corrupt-/)
    expect(readFileSync(join(userData.path, kept), 'utf8')).toBe(text)
    expect(logged.mock.calls.flat().join(' ')).toContain(kept)
  })

  it('UTF-8이 아닌 바이트도 그대로 보관한다', () => {
    const bytes = Buffer.from([0x7b, 0xff, 0x00, 0xfe])
    writeFileSync(settingsFile(), bytes)

    saveSettings({})

    expect(readFileSync(join(userData.path, otherFiles()[0]))).toEqual(bytes)
  })

  it('다르게 깨진 파일은 앞서 보관한 것을 덮지 않는다', () => {
    writeFileSync(settingsFile(), '{"a')
    saveSettings({})
    writeFileSync(settingsFile(), '{"b')
    saveSettings({})

    const kept = otherFiles().map((name) => readFileSync(join(userData.path, name), 'utf8'))
    expect(kept.sort()).toEqual(['{"a', '{"b'])
  })

  it('보관하지 못하면 저장하지 않고, 쓰다 만 보관본도 남기지 않는다', () => {
    writeFileSync(settingsFile(), '{"terminal')
    failHalfway('ENOSPC')

    expect(() => saveSettings({ language: 'en' })).toThrow('ENOSPC')
    expect(readFileSync(settingsFile(), 'utf8')).toBe('{"terminal')
    expect(otherFiles()).toEqual([])
  })

  it('저장이 거듭 실패해도 보관본은 하나다', () => {
    writeFileSync(settingsFile(), '{"terminal')
    const rename = vi.mocked(renameSync).getMockImplementation()!
    vi.mocked(renameSync).mockImplementation((from, to) => {
      if (to === settingsFile()) throw systemError('EIO')
      rename(from, to)
    })

    expect(() => saveSettings({})).toThrow('EIO')
    expect(() => saveSettings({})).toThrow('EIO')

    expect(otherFiles()).toHaveLength(1)
  })
})

describe('읽지 못한 설정 파일', () => {
  it.each(['EACCES', 'EPERM', 'EMFILE', 'EBUSY'])(
    '%s: 저장을 거부하고, 다시 읽히면 이어서 저장한다',
    (code) => {
      writeRaw({ terminal: 'iterm' })
      vi.mocked(readFileSync).mockImplementationOnce(() => {
        throw systemError(code)
      })
      expect(readSettings()).toMatchObject({
        settings: { terminal: 'auto' },
        problem: 'unreadable'
      })
      expect(logged).toHaveBeenCalled()

      vi.mocked(readFileSync).mockImplementationOnce(() => {
        throw systemError(code)
      })
      expect(() => saveSettings({ language: 'en' })).toThrow(code)
      expect(readRaw()).toEqual({ terminal: 'iterm' })

      saveSettings({ language: 'en' })
      expect(readRaw()).toMatchObject({ terminal: 'iterm', language: 'en' })
    }
  )

  it('파일 자리에 폴더가 있으면 건드리지 않는다', () => {
    mkdirSync(settingsFile())

    expect(readSettings().problem).toBe('unreadable')
    expect(() => saveSettings({})).toThrow('EISDIR')
    expect(statSync(settingsFile()).isDirectory()).toBe(true)
  })
})

describe('저장 도중의 실패', () => {
  it('디스크가 가득 차면 이전 파일을 두고 임시 파일을 치운다', () => {
    writeRaw({ terminal: 'iterm' })
    failHalfway('ENOSPC')

    expect(() => saveSettings({ language: 'en' })).toThrow('ENOSPC')
    expect(readRaw()).toEqual({ terminal: 'iterm' })
    expect(otherFiles()).toEqual([])
  })

  it.each(['EPERM', 'EACCES', 'EBUSY'])(
    '%s: 다른 프로그램이 잠깐 잡고 있으면 다시 시도해 저장한다',
    (code) => {
      writeRaw({ terminal: 'iterm' })
      for (let i = 0; i < 3; i++) {
        vi.mocked(renameSync).mockImplementationOnce(() => {
          throw systemError(code)
        })
      }

      saveSettings({ language: 'en' })

      expect(readRaw()).toMatchObject({ terminal: 'iterm', language: 'en' })
      expect(otherFiles()).toEqual([])
    }
  )

  it('기다려도 풀리지 않을 오류는 다시 시도하지 않는다', () => {
    writeRaw({ terminal: 'iterm' })
    vi.mocked(renameSync).mockImplementation(() => {
      throw systemError('EIO')
    })

    expect(() => saveSettings({ language: 'en' })).toThrow('EIO')
    expect(renameSync).toHaveBeenCalledTimes(1)
  })

  it('이름을 끝내 바꾸지 못하면 이전 파일을 두고 임시 파일을 치운다', () => {
    writeRaw({ terminal: 'iterm' })
    vi.mocked(renameSync).mockImplementation(() => {
      throw systemError('EPERM')
    })

    expect(() => saveSettings({ language: 'en' })).toThrow('EPERM')
    expect(readRaw()).toEqual({ terminal: 'iterm' })
    expect(otherFiles()).toEqual([])
  })
})

describe('저장한 파일', () => {
  it('연달아 저장해도 앞서 저장한 값이 남는다', () => {
    saveSettings({ terminal: 'iterm' })
    saveSettings({ language: 'ko' })
    const last = saveSettings({ sidebarSort: 'name' })

    expect(last).toMatchObject({ terminal: 'iterm', language: 'ko', sidebarSort: 'name' })
    expect(loadSettings()).toEqual(last)
    expect(otherFiles()).toEqual([])
  })

  it('모르는 값은 저장하지 않고, 돌려준 값이 다시 읽은 값과 같다', () => {
    const saved = saveSettings({ fontScale: 'huge' } as unknown as Partial<AppSettings>)

    expect(saved.fontScale).toBe('normal')
    expect(readRaw()).toEqual(saved)
  })

  it('다 쓴 내용을 디스크에 내린 뒤에 이름을 바꾼다', () => {
    saveSettings({ language: 'ko' })

    const [, , options] = vi.mocked(writeFileSync).mock.calls[0]
    expect(options).toMatchObject({ flush: true })
    expect(vi.mocked(writeFileSync).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(renameSync).mock.invocationCallOrder[0]
    )
  })

  it('앱이 둘 떠 있어도 겹치지 않는 임시 파일에 쓴다', () => {
    saveSettings({ language: 'ko' })

    const [temporary] = vi.mocked(renameSync).mock.calls[0]
    expect(String(temporary).split('.')).toContain(String(process.pid))
  })

  it('다른 앱이 쓰고 있는 임시 파일은 건드리지 않는다', () => {
    const other = `settings.json.${process.pid + 1}.tmp`
    writeFileSync(join(userData.path, other), '{"lang')

    saveSettings({ language: 'ko' })

    expect(otherFiles()).toEqual([other])
    expect(readFileSync(join(userData.path, other), 'utf8')).toBe('{"lang')
  })

  // 664 는 흔한 umask(022)에 깎이는 권한이다
  it.skipIf(process.platform === 'win32').each([
    ['600', 0o600],
    ['664', 0o664]
  ])('파일 권한을 그대로 잇는다 (%s)', (_, mode) => {
    writeRaw({ terminal: 'iterm' })
    chmodSync(settingsFile(), mode)

    saveSettings({ language: 'ko' })

    expect(statSync(settingsFile()).mode & 0o777).toBe(mode)
  })

  it.skipIf(process.platform === 'win32')('보관본도 원본의 권한을 잇는다', () => {
    writeFileSync(settingsFile(), '{"terminal')
    chmodSync(settingsFile(), 0o600)

    saveSettings({})

    expect(statSync(join(userData.path, otherFiles()[0])).mode & 0o777).toBe(0o600)
  })

  it('읽기 전용으로 잠근 파일은 바꾸지 않는다', () => {
    writeRaw({ terminal: 'iterm' })
    chmodSync(settingsFile(), 0o444)

    expect(() => saveSettings({ language: 'ko' })).toThrow()
    expect(readRaw()).toEqual({ terminal: 'iterm' })
  })

  it('깨진 채 잠긴 파일도 잠금을 풀면 저장한다', () => {
    writeFileSync(settingsFile(), '{"terminal')
    chmodSync(settingsFile(), 0o444)
    expect(() => saveSettings({ language: 'ko' })).toThrow()

    chmodSync(settingsFile(), 0o644)
    saveSettings({ language: 'ko' })

    expect(readRaw()).toMatchObject({ language: 'ko' })
    expect(otherFiles()).toHaveLength(1)
  })
})

describe('심볼릭 링크로 된 설정 파일', () => {
  let shared: string

  beforeEach(() => {
    shared = mkdtempSync(join(tmpdir(), 'wake-shared-'))
  })

  afterEach(() => {
    rmSync(shared, { recursive: true, force: true })
  })

  it('링크를 남기고 가리키는 파일을 바꾼다', () => {
    writeFileSync(join(shared, 'wake.json'), JSON.stringify({ terminal: 'iterm' }))
    symlinkSync(join(shared, 'wake.json'), settingsFile())

    saveSettings({ language: 'ko' })

    expect(lstatSync(settingsFile()).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(join(shared, 'wake.json'), 'utf8'))).toMatchObject({
      terminal: 'iterm',
      language: 'ko'
    })
    expect(readdirSync(shared)).toEqual(['wake.json'])
  })

  it('폴더까지 링크여도 상대 경로를 실제 위치에서 푼다', () => {
    mkdirSync(join(shared, 'app'))
    writeFileSync(join(shared, 'wake.json'), JSON.stringify({ terminal: 'iterm' }))
    symlinkSync(join('..', 'wake.json'), join(shared, 'app', 'settings.json'))
    symlinkSync(join(shared, 'app'), join(userData.path, 'link'))
    userData.path = join(userData.path, 'link')

    saveSettings({ language: 'ko' })

    expect(JSON.parse(readFileSync(join(shared, 'wake.json'), 'utf8'))).toMatchObject({
      terminal: 'iterm',
      language: 'ko'
    })
    expect(lstatSync(settingsFile()).isSymbolicLink()).toBe(true)
  })

  // store/v1 을 가리키는 current 에서 한 칸 올라가면 옆 폴더가 아니라 store 다
  it.each([true, false])(
    "링크 폴더를 지나는 '..' 도 실제 위치에서 푼다 (대상 있음: %s)",
    (exists) => {
      mkdirSync(join(shared, 'store', 'v1'), { recursive: true })
      symlinkSync(join(shared, 'store', 'v1'), join(userData.path, 'current'))
      symlinkSync('current/../wake.json', settingsFile())
      const target = join(shared, 'store', 'wake.json')
      if (exists) writeFileSync(target, JSON.stringify({ terminal: 'iterm' }))

      saveSettings({ language: 'ko' })

      expect(JSON.parse(readFileSync(target, 'utf8'))).toMatchObject({
        terminal: exists ? 'iterm' : 'auto',
        language: 'ko'
      })
      expect(loadSettings().language).toBe('ko')
      expect(readdirSync(userData.path).sort()).toEqual(['current', 'settings.json'])
    }
  )

  it('가리키는 파일이 없으면 기록하고, 저장할 때 그 자리에 만든다', () => {
    symlinkSync(join(shared, 'wake.json'), settingsFile())

    expect(readSettings().problem).toBeNull()
    expect(logged).toHaveBeenCalled()

    saveSettings({ language: 'ko' })

    expect(lstatSync(settingsFile()).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(join(shared, 'wake.json'), 'utf8'))).toMatchObject({
      language: 'ko'
    })
  })
})
