import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyTheme,
  nextTheme,
  readChoice,
  remember,
  resolveTheme,
  THEME_KEY
} from '@/lib/theme'

/**
 * The browser supplies these two globals; a test has to. Node 22 ships its own
 * `localStorage` global that is undefined without a flag, so stubbing it is also
 * what keeps the value out of reach of anything else in the suite.
 */
function memoryStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() {
      return entries.size
    },
    clear: () => entries.clear(),
    getItem: (key) => entries.get(key) ?? null,
    key: (index) => [...entries.keys()][index] ?? null,
    removeItem: (key) => entries.delete(key),
    setItem: (key, value) => entries.set(key, value)
  } as Storage
}

/** A browser where the person refused storage, or the platform threw on access. */
function blockedStorage(): Storage {
  const refuse = (): never => {
    throw new Error('Storage is blocked')
  }
  return {
    get length() {
      return refuse()
    },
    clear: refuse,
    getItem: refuse,
    key: refuse,
    removeItem: refuse,
    setItem: refuse
  } as unknown as Storage
}

function systemPrefers(dark: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: query.includes('dark') ? dark : false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {}
      }) as unknown as MediaQueryList
  )
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.documentElement.className = ''
})

describe('nextTheme', () => {
  it('toggles in both directions', () => {
    expect(nextTheme('light')).toBe('dark')
    expect(nextTheme('dark')).toBe('light')
  })
})

describe('readChoice', () => {
  it('is the system preference when nothing is stored', () => {
    expect(readChoice()).toBe('system')
  })

  it('prefers the stored choice', () => {
    localStorage.setItem(THEME_KEY, 'light')
    expect(readChoice()).toBe('light')
  })

  it('treats a stored value it does not understand as no choice', () => {
    localStorage.setItem(THEME_KEY, 'sepia')
    expect(readChoice()).toBe('system')
  })

  it('is the system preference when storage throws', () => {
    // A private window, a blocked third-party context, or a platform that
    // refuses the API: reading the theme must not be the thing that breaks the
    // header, so the failure is a missing choice.
    vi.stubGlobal('localStorage', blockedStorage())
    expect(readChoice()).toBe('system')
  })
})

describe('resolveTheme', () => {
  it('follows the system while the choice is system', () => {
    systemPrefers(true)
    expect(resolveTheme('system')).toBe('dark')
    systemPrefers(false)
    expect(resolveTheme('system')).toBe('light')
  })

  it('ignores the system once a choice is made', () => {
    systemPrefers(true)
    expect(resolveTheme('light')).toBe('light')
    systemPrefers(false)
    expect(resolveTheme('dark')).toBe('dark')
  })
})

describe('applyTheme', () => {
  it('sets the class the CSS reads', () => {
    applyTheme('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    applyTheme('light')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })
})

describe('remember', () => {
  it('stores the choice the next load reads', () => {
    remember('dark')
    expect(localStorage.getItem(THEME_KEY)).toBe('dark')
  })

  it('does not throw when storage refuses the write', () => {
    vi.stubGlobal('localStorage', blockedStorage())
    expect(() => remember('dark')).not.toThrow()
  })
})
