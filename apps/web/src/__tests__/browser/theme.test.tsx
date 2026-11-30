/**
 * The palette obeys the stored choice, and a bare start follows the machine.
 *
 * The machine's own preference cannot be set from inside the page, so the leg
 * that flips `prefers-color-scheme` is not here: what is here is which of the two
 * palettes a person gets, that the choice is written down, and that a second mount
 * reads it back instead of asking again.
 */
import { MemoryRouter } from 'react-router-dom'
import { expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import App from '@/App'
import { ThemeProvider } from '@/context/ThemeProvider'

const KEY = 'sozos:theme'

const isDark = () => document.documentElement.classList.contains('dark')

const background = () =>
  getComputedStyle(document.documentElement).backgroundColor

async function mount() {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>
    </ThemeProvider>
  )
}

it('starts on the machine’s palette and writes nothing', async () => {
  const screen = await mount()
  await expect
    .element(page.getByRole('button', { name: /Switch to (dark|light) theme/ }))
    .toBeVisible()
  expect(localStorage.getItem(KEY)).toBeNull()
  screen.unmount()
})

it('keeps the palette a press chose through a second mount', async () => {
  localStorage.setItem(KEY, 'light')
  const first = await mount()
  expect(isDark()).toBe(false)
  const lightBackground = background()

  await page.getByRole('button', { name: 'Switch to dark theme' }).click()
  expect(isDark()).toBe(true)
  const darkBackground = background()
  // Two palettes, not two labels: the surfaces have to differ.
  expect(darkBackground).not.toBe(lightBackground)
  expect(localStorage.getItem(KEY)).toBe('dark')
  first.unmount()

  const second = await mount()
  await expect
    .element(page.getByRole('button', { name: 'Switch to light theme' }))
    .toBeVisible()
  expect(isDark()).toBe(true)
  expect(background()).toBe(darkBackground)

  // The choice is the only thing the app wrote, so it is the only thing to clear.
  localStorage.removeItem(KEY)
  second.unmount()
  const third = await mount()
  expect(localStorage.getItem(KEY)).toBeNull()
  third.unmount()
})
