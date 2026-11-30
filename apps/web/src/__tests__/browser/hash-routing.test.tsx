/**
 * The wizard addresses screens by hash, so a link a person copies keeps working
 * and a cold one lands where it can do something.
 */
import { HashRouter } from 'react-router-dom'
import { expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import App from '@/App'
import { ThemeProvider } from '@/context/ThemeProvider'

/** The hash router keeps its state in the address bar, so this is the door. */
async function openAt(hash: string) {
  window.location.hash = hash
  return render(
    <ThemeProvider>
      <HashRouter>
        <App />
      </HashRouter>
    </ThemeProvider>
  )
}

it('renders both connections at the setup screen and waits for them', async () => {
  const screen = await openAt('#/connect')
  await expect
    .element(page.getByRole('heading', { name: 'Set up your import.' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('heading', { name: 'Choose your cloud drive.' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('heading', { name: 'Choose a Sia app.' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Connect Dropbox' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: /Choose files/ }))
    .toBeDisabled()
  await screen.unmount()
})

it('keeps the wizard reachable at the hash a press produced', async () => {
  let screen = await openAt('#/')
  await page.getByRole('button', { name: /Set up your import/i }).click()
  expect(window.location.hash).toBe('#/connect')
  // A second mount is a reload: the hash is all that survives it.
  await screen.unmount()
  screen = await openAt('#/connect')
  await expect
    .element(page.getByRole('heading', { name: 'Set up your import.' }))
    .toBeVisible()
  await screen.unmount()
})

it('lands a cold wizard URL on the front door', async () => {
  for (const hash of ['#/select-files', '#/review', '#/transfer']) {
    // One address bar serves the page, so each hash is only a test of the guard
    // once the previous screen has settled.
    // oxlint-disable-next-line no-await-in-loop
    const screen = await openAt(hash)
    // oxlint-disable-next-line no-await-in-loop
    await expect
      .element(
        page.getByRole('heading', {
          name: 'Copy files from your cloud drive to Sia.'
        })
      )
      .toBeVisible()
    expect(window.location.hash).toBe('#/')
    await screen.unmount()
  }
})
