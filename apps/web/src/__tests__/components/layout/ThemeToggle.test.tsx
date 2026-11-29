import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ThemeProvider } from '@/context/ThemeProvider'
import { THEME_KEY } from '@/lib/theme'
import { ThemeToggle } from '@/components/layout/ThemeToggle'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'

// This jsdom has no localStorage, so the test supplies the one thing the toggle
// needs from it and nothing else.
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

let storage = memoryStorage()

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
  storage = memoryStorage()
  vi.stubGlobal('localStorage', storage)
  systemPrefers(false)
  document.documentElement.classList.remove('dark')
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.documentElement.className = ''
})

it('names what it will do, and does it', async () => {
  await render(
    <ThemeProvider>
      <ThemeToggle />
    </ThemeProvider>
  )

  await userEvent.click(
    page.getByRole('button', { name: 'Switch to dark theme' })
  )

  expect(document.documentElement.classList.contains('dark')).toBe(true)
  expect(storage.getItem(THEME_KEY)).toBe('dark')
  await expect
    .element(page.getByRole('button', { name: 'Switch to light theme' }))
    .toBeVisible()
})

it('flips back and remembers the return trip', async () => {
  document.documentElement.classList.add('dark')
  storage.setItem(THEME_KEY, 'dark')
  await render(
    <ThemeProvider>
      <ThemeToggle />
    </ThemeProvider>
  )

  await userEvent.click(
    page.getByRole('button', { name: 'Switch to light theme' })
  )

  expect(document.documentElement.classList.contains('dark')).toBe(false)
  expect(storage.getItem(THEME_KEY)).toBe('light')
})

it('starts on the palette the page is already wearing', async () => {
  // No stored choice: the toggle reads the same system preference the first
  // paint used, so its label cannot disagree with the page behind it.
  systemPrefers(true)
  await render(
    <ThemeProvider>
      <ThemeToggle />
    </ThemeProvider>
  )
  await expect
    .element(page.getByRole('button', { name: 'Switch to light theme' }))
    .toBeVisible()
})
