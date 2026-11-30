/**
 * Reach the cloud-drive step the way a person does: the front door, the Sia card,
 * a new access, the phrase, an approval, then the app connection.
 *
 * The worker is the app's own, swapped for one whose account is synthetic: the
 * transport builds it lazily on the first connection, so replacing `Worker`
 * before the first render is enough.
 *
 * The approval tab is left to the browser: the app opens a real window and reads
 * the address back from it, so a stub would have to imitate the app's own step.
 */
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import App from '@/App'
import { ThemeProvider } from '@/context/ThemeProvider'

let restoreWorker: (() => void) | undefined

function substituteWorker() {
  const Native = window.Worker
  window.Worker = class extends Native {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(
        String(url).includes('/sia-worker.')
          ? new URL('./controlled.worker.ts', import.meta.url)
          : url,
        options
      )
    }
  } as typeof Worker
  restoreWorker = () => {
    window.Worker = Native
  }
}

// The transport builds a worker on each connection, so the substitution has to
// outlive the render it was made for and is put back once the file's last case
// has run.
afterEach(() => {
  restoreWorker?.()
  restoreWorker = undefined
})

export async function openConnectedSource() {
  substituteWorker()
  const screen = await render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>
    </ThemeProvider>
  )
  await page.getByRole('button', { name: 'Set up your import' }).click()
  await page
    .getByRole('button', { name: /Sia Storage Free account available/i })
    .click()
  await page.getByRole('button', { name: 'Create new access' }).click()
  const saved = page.getByRole('checkbox', {
    name: /I saved these recovery words/i
  })
  await expect.element(saved).toBeVisible()
  await saved.click()
  await page.getByRole('button', { name: 'Request approval' }).click()
  await page.getByRole('button', { name: 'Open approval in new tab' }).click()
  await page.getByRole('button', { name: 'Connect app' }).click()
  await expect.element(page.getByText('Sia Storage is ready.')).toBeVisible()
  return screen
}
