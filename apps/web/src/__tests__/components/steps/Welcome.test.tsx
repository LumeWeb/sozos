import { afterEach, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { Welcome } from '@/components/steps/Welcome'
import { registerAllPlugins } from '@/plugins'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'

const boundary = vi.hoisted(() => ({
  resume: vi.fn(async () => {}),
  available: false,
  saved: false
}))
vi.mock('@/context', () => ({
  useMigration: () => ({
    hasIncompleteMigration: boundary.available,
    hasSavedImports: boundary.saved,
    beginResume: boundary.resume,
    checkpointError: null
  })
}))
// The welcome screen names the drives from the registry, so the registry is the
// thing this file has to set up.
registerAllPlugins()
afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  boundary.available = false
  boundary.saved = false
})

it('names every drive the registry offers, rather than a list spelled out in the copy', async () => {
  vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'synthetic-google')
  vi.stubEnv('VITE_DROPBOX_CLIENT_ID', 'synthetic-dropbox')
  vi.stubEnv('VITE_ONEDRIVE_CLIENT_ID', 'synthetic-onedrive')
  await render(
    <MemoryRouter>
      <Welcome />
    </MemoryRouter>
  )
  const intro = page.getByText(/choose files from/i).element().textContent ?? ''
  for (const drive of [
    'Google Drive',
    'Dropbox',
    'OneDrive',
    'Nextcloud',
    'Koofr'
  ])
    expect(intro).toContain(drive)
})

it('takes its one action to the setup screen', async () => {
  await render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<Welcome />} />
        <Route path="/connect" element={<h1>Destination ready</h1>} />
      </Routes>
    </MemoryRouter>
  )
  await expect
    .element(
      page.getByRole('heading', {
        name: 'Copy files from your cloud drive to Sia.'
      })
    )
    .toBeVisible()
  await expect
    .element(page.getByRole('region', { name: 'Saved imports' }))
    .not.toBeInTheDocument()
  await userEvent.click(
    page.getByRole('button', { name: /Set up your import/i })
  )
  await expect
    .element(page.getByRole('heading', { name: 'Destination ready' }))
    .toBeVisible()
})

it('shows a prominent path when only completed imports are saved', async () => {
  boundary.saved = true
  await render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<Welcome />} />
        <Route path="/saved-imports" element={<h1>All saved imports</h1>} />
      </Routes>
    </MemoryRouter>
  )
  const saved = page.getByRole('region', { name: 'Saved imports' })
  const link = saved.getByRole('link', { name: /View saved imports/i })
  expect(link.element().className).toContain('button')
  await userEvent.click(link)
  await expect
    .element(page.getByRole('heading', { name: 'All saved imports' }))
    .toBeVisible()
})

it('offers explicit saved-import selection without starting it automatically', async () => {
  boundary.available = true
  boundary.saved = true
  await render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<Welcome />} />
        <Route path="/connect" element={<h1>Reconnect destination</h1>} />
      </Routes>
    </MemoryRouter>
  )
  expect(boundary.resume).not.toHaveBeenCalled()
  const saved = page.getByRole('region', { name: 'Saved imports' })
  await expect
    .element(saved.getByRole('link', { name: /View saved imports/i }))
    .toBeVisible()
  await userEvent.click(
    saved.getByRole('button', { name: /Continue saved import/i })
  )
  expect(boundary.resume).toHaveBeenCalledOnce()
  await expect
    .element(page.getByRole('heading', { name: 'Reconnect destination' }))
    .toBeVisible()
})
