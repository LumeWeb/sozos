import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { THEME_KEY } from '@/lib/theme'
import themeInitText from '@/lib/theme-init.js?raw'

/**
 * The first-paint half of the theme, run where it runs.
 *
 * `theme-init.js` is inlined into `<head>` by `vite-theme-init.ts` and imported
 * by `theme.ts`. These tests run that module's own text against a real document,
 * which is the only way to know the script the browser gets before paint still
 * answers the question the provider asks later. That the build inlines this same
 * text is `theme-init.test.ts`.
 */
function applyInlinedScript(): void {
  new Function(themeInitText)()
}

function memoryStorage(entries: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(entries))
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => map.delete(key),
    setItem: (key, value) => map.set(key, value)
  } as Storage
}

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
  document.documentElement.className = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.documentElement.className = ''
})

it('wears the palette the stored choice names', () => {
  systemPrefers(false)
  vi.stubGlobal('localStorage', memoryStorage({ [THEME_KEY]: 'dark' }))
  applyInlinedScript()
  expect(document.documentElement.classList.contains('dark')).toBe(true)
})

it('follows the machine when nothing is stored', () => {
  systemPrefers(true)
  vi.stubGlobal('localStorage', memoryStorage())
  applyInlinedScript()
  expect(document.documentElement.classList.contains('dark')).toBe(true)
})

it('still follows the machine when storage is blocked', () => {
  systemPrefers(true)
  vi.stubGlobal('localStorage', blockedStorage())
  expect(() => applyInlinedScript()).not.toThrow()
  expect(document.documentElement.classList.contains('dark')).toBe(true)
})

it('treats a stored value it does not understand as no choice', () => {
  systemPrefers(true)
  vi.stubGlobal('localStorage', memoryStorage({ [THEME_KEY]: 'sepia' }))
  applyInlinedScript()
  expect(document.documentElement.classList.contains('dark')).toBe(true)
})

it('is safe to run twice, which is what the app does', () => {
  // The inline script runs before paint; importing `theme.ts` runs it again.
  systemPrefers(true)
  vi.stubGlobal('localStorage', memoryStorage())
  applyInlinedScript()
  applyInlinedScript()
  expect(document.documentElement.classList.contains('dark')).toBe(true)
})
