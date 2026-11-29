import { beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { ConnectSetup } from '@/components/steps/ConnectSetup'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'

const state = vi.hoisted(() => ({
  sourceProvider: null as null | { name: string },
  destinationWriter: null as null | { getAppMeta: () => { name: string } },
  selectedFiles: [] as unknown[],
  migrationPlan: null as null | {
    itemCount: number
    totalSize: number
    source: { adapter: string }
  },
  progress: null,
  isResuming: false,
  // The cards read a lot of the context; only the parts this screen decides on
  // are modelled, the rest is inert.
  busy: false
}))
vi.mock('@/context', () => ({ useMigration: () => state }))
vi.mock('@/plugins', () => ({
  cloudRegistry: { listProviders: () => [], getPlugin: () => undefined },
  storageApplications: { list: () => [] }
}))
vi.mock('@/components/steps/destination/DestinationCard', () => ({
  DestinationCard: () => <p>Sia app card</p>
}))
vi.mock('@/components/steps/source/SourceCard', () => ({
  SourceCard: () => <p>Drive card</p>
}))

beforeEach(() => {
  state.sourceProvider = null
  state.destinationWriter = null
  state.migrationPlan = null
  state.isResuming = false
})

async function mount() {
  return await render(
    <MemoryRouter initialEntries={['/connect']}>
      <Routes>
        <Route path="/connect" element={<ConnectSetup />} />
        <Route path="/select-files" element={<h1>Files</h1>} />
      </Routes>
    </MemoryRouter>
  )
}

it('shows both connections on one screen instead of one per page', async () => {
  await mount()
  await expect.element(page.getByText('Sia app card')).toBeVisible()
  await expect.element(page.getByText('Drive card')).toBeVisible()
  await expect
    .element(page.getByRole('heading', { name: 'Set up your import.' }))
    .toBeVisible()
})

it('will not go on until both ends are connected, and says which one is missing', async () => {
  const first = await mount()
  const next = page.getByRole('button', { name: /Choose files/ })
  expect((next.element() as HTMLButtonElement).disabled).toBe(true)
  await expect
    .element(page.getByText('Connect a Sia app to continue.'))
    .toBeVisible()
  await first.unmount()

  state.destinationWriter = { getAppMeta: () => ({ name: 'Sia Storage' }) }
  const second = await mount()
  expect(
    (
      page
        .getByRole('button', { name: /Choose files/ })
        .element() as HTMLButtonElement
    ).disabled
  ).toBe(true)
  await expect
    .element(page.getByText('Choose a cloud drive to continue.'))
    .toBeVisible()
  await second.unmount()

  state.sourceProvider = { name: 'dropbox' }
  await mount()
  const ready = page.getByRole('button', { name: /Choose files/ })
  expect((ready.element() as HTMLButtonElement).disabled).toBe(false)
  await expect
    .element(
      page.getByText(
        'Both are connected. Nothing is copied until you review the list.'
      )
    )
    .toBeVisible()
  await userEvent.click(ready)
  await expect
    .element(page.getByRole('heading', { name: 'Files' }))
    .toBeVisible()
})

it('opens the saved import on the page that reviews it when resuming', async () => {
  state.destinationWriter = { getAppMeta: () => ({ name: 'Sia Storage' }) }
  state.sourceProvider = { name: 'dropbox' }
  state.isResuming = true
  state.migrationPlan = {
    itemCount: 3,
    totalSize: 1000,
    source: { adapter: 'dropbox' }
  }
  await mount()
  await userEvent.click(
    page.getByRole('button', { name: /Review what remains/ })
  )
  // Review is a pause over the picker, which is where resume lands.
  await expect
    .element(page.getByRole('heading', { name: 'Files' }))
    .toBeVisible()
})
