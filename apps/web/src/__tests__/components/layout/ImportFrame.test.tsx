import { beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { registerAllPlugins } from '@/plugins'
import { ImportFrame } from '@/components/layout/ImportFrame'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

// A drive's name comes from the drive, so the frame can only name one that this
// build has registered.
beforeAll(() => registerAllPlugins())

const state = vi.hoisted(() => ({
  sourceProvider: null as { name: string } | null,
  destinationWriter: null as { getAppMeta: () => { name: string } } | null,
  selectedFiles: [] as { path: string; size: number }[],
  migrationPlan: null as { itemCount: number; totalSize: number } | null,
  progress: null as null | { completedCount: number }
}))
vi.mock('@/context', () => ({
  useMigration: () => ({
    sourceProvider: state.sourceProvider,
    destinationWriter: state.destinationWriter,
    selectedFiles: state.selectedFiles
  }),
  useImportRun: () => ({
    progress: state.progress,
    migrationPlan: state.migrationPlan
  })
}))

beforeEach(() => {
  state.sourceProvider = null
  state.destinationWriter = null
  state.selectedFiles = []
  state.migrationPlan = null
  state.progress = null
})

async function mount(start = '/select-files') {
  return await render(
    <MemoryRouter initialEntries={[start]}>
      <ImportFrame />
    </MemoryRouter>
  )
}

it('says what is missing instead of showing a blank slot', async () => {
  await mount()
  await expect.element(page.getByText('No drive yet')).toBeVisible()
  await expect.element(page.getByText('No Sia app yet')).toBeVisible()
  await expect.element(page.getByText('Nothing selected yet')).toBeVisible()
})

it('names both ends and the size once they are known', async () => {
  state.sourceProvider = { name: 'google-drive' }
  state.destinationWriter = { getAppMeta: () => ({ name: 'Sia Storage' }) }
  state.selectedFiles = [
    { path: '/a.jpg', size: 1_000_000 },
    { path: '/b.jpg', size: 560_000 }
  ]
  await mount()
  await expect.element(page.getByText('Google Drive')).toBeVisible()
  await expect.element(page.getByText('Sia Storage')).toBeVisible()
  await expect.element(page.getByText('2 files · 1.5 MB')).toBeVisible()
})

it('reports the copy instead of the selection once copying has started', async () => {
  state.sourceProvider = { name: 'dropbox' }
  state.destinationWriter = { getAppMeta: () => ({ name: 'Sia Storage' }) }
  state.selectedFiles = [{ path: '/a.jpg', size: 1_000_000 }]
  state.migrationPlan = { itemCount: 13, totalSize: 156_000_000 }
  state.progress = { completedCount: 4 }
  await mount('/transfer')
  await expect.element(page.getByText('4 of 13 confirmed')).toBeVisible()
})

it('keeps counting confirmations after the copy settles, not the selection', async () => {
  state.sourceProvider = { name: 'dropbox' }
  state.destinationWriter = { getAppMeta: () => ({ name: 'Sia Storage' }) }
  state.migrationPlan = { itemCount: 13, totalSize: 156_000_000 }
  state.progress = { completedCount: 13 }
  await mount('/transfer')
  // "13 files" would read as if nothing had been copied yet.
  await expect.element(page.getByText('13 of 13 confirmed')).toBeVisible()
})

it('stays out of the way on the front door and the saved-import list', async () => {
  state.sourceProvider = { name: 'dropbox' }
  const front = await mount('/')
  expect(front.container.querySelector('[data-slot="frame"]')).toBeNull()
  const saved = await mount('/saved-imports')
  expect(saved.container.querySelector('[data-slot="frame"]')).toBeNull()
})
