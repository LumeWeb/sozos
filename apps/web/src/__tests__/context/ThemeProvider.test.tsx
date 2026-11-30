import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { THEME_KEY } from '@/lib/theme'
import { ThemeProvider, useTheme } from '@/context/ThemeProvider'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'
import { act } from '@/__tests__/test-utils/act'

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

/** A media query whose answer the test can change, and that notifies listeners. */
function watchableSystem(dark: boolean) {
  const listeners: (() => void)[] = []
  let matches = dark
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        get matches() {
          return query.includes('dark') ? matches : false
        },
        media: query,
        addEventListener: (_: string, listener: () => void) => {
          listeners.push(listener)
        },
        // The browser stops calling a listener once it is removed, so the double
        // has to as well: a stale listener would keep voting after the choice.
        removeEventListener: (_: string, listener: () => void) => {
          const index = listeners.indexOf(listener)
          if (index >= 0) listeners.splice(index, 1)
        }
      }) as unknown as MediaQueryList
  )
  return (next: boolean) => {
    matches = next
    act(() => listeners.forEach((listener) => listener()))
  }
}

function Probe() {
  const { theme, toggle } = useTheme()
  return (
    <button type="button" onClick={toggle}>
      {theme}
    </button>
  )
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.documentElement.className = ''
})

it('refuses to be used outside a provider, rather than inventing a theme', async () => {
  // The upstream component throws for the same reason: a default theme would be
  // one more value that can disagree with the class on the document.
  await expect(render(<Probe />)).rejects.toThrow(/ThemeProvider/)
})

it('starts from the class the pre-paint script already set', async () => {
  document.documentElement.classList.add('dark')
  localStorage.setItem(THEME_KEY, 'dark')
  await render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>
  )
  expect(page.getByRole('button').element().textContent).toBe('dark')
})

it('toggles the class and remembers the choice', async () => {
  await render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>
  )
  await page.getByRole('button').click()
  expect(page.getByRole('button').element().textContent).toBe('dark')
  expect(document.documentElement.classList.contains('dark')).toBe(true)
  expect(localStorage.getItem(THEME_KEY)).toBe('dark')
})

it('follows the system while nobody has chosen', async () => {
  const setSystem = watchableSystem(false)
  await render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>
  )
  expect(page.getByRole('button').element().textContent).toBe('light')
  setSystem(true)
  expect(page.getByRole('button').element().textContent).toBe('dark')
  expect(document.documentElement.classList.contains('dark')).toBe(true)
})

it('stops following the system once the person has chosen', async () => {
  const setSystem = watchableSystem(false)
  await render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>
  )
  await page.getByRole('button').click() // a dark choice
  expect(page.getByRole('button').element().textContent).toBe('dark')
  setSystem(false)
  // The machine prefers light, and it no longer gets a vote.
  expect(page.getByRole('button').element().textContent).toBe('dark')
  expect(document.documentElement.classList.contains('dark')).toBe(true)
})

it('agrees with a second tab that changed the theme', async () => {
  await render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>
  )
  expect(page.getByRole('button').element().textContent).toBe('light')
  act(() => {
    localStorage.setItem(THEME_KEY, 'dark')
    window.dispatchEvent(
      new StorageEvent('storage', { key: THEME_KEY, newValue: 'dark' })
    )
  })
  expect(page.getByRole('button').element().textContent).toBe('dark')
  expect(document.documentElement.classList.contains('dark')).toBe(true)
})
