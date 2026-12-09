import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import {
  ItemState,
  Placement,
  PlanMechanism,
  SelectionKind,
  type ByteTransferPlan,
  type ItemOutcome,
  type TransferProgress as ProgressState,
  type FileResource,
  OUTCOME
} from '@sozos/contracts'
import { TransferProgress } from '@/components/steps/transfer/TransferProgress'
import {
  beginPerfRun,
  finishPerfRun,
  perfMeter,
  resetPerf
} from '@/lib/performance'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

/**
 * The screen with a run behind it: the figures the run slice publishes reach the
 * parts that draw them, and a bookmark to it says what is happening.
 */
const state = vi.hoisted(() => ({
  progress: null as ProgressState | null,
  plan: null as ByteTransferPlan | null,
  executing: false,
  pauseRequested: false,
  measured: false,
  dismiss: vi.fn(),
  pauseImport: vi.fn(),
  continueImport: vi.fn()
}))
vi.mock('@/context', () => ({
  useImportRun: () => ({
    progress: state.progress,
    migrationPlan: state.plan,
    measured: state.measured
  }),
  useMigration: () => ({
    migrationPlan: state.plan,
    migrationError: null,
    isExecuting: state.executing,
    previewStates: {},
    dismissIncompleteMigration: state.dismiss,
    pauseRequested: state.pauseRequested,
    pauseImport: state.pauseImport,
    continueImport: state.continueImport
  })
}))

const binding = {
  adapter: 'synthetic',
  deployment: 'https://fixture.invalid',
  principal: 'account',
  namespace: 'drive',
  root: 'root'
}

const outcome: ItemOutcome = { kind: OUTCOME.committed }

beforeEach(() => {
  state.plan = {
    id: 'reviewed',
    itemCount: 1,
    totalSize: 1_000,
    createdAt: 1,
    updatedAt: 1,
    mechanism: PlanMechanism.Bytes,
    placement: Placement.PreservePath,
    source: binding,
    destination: binding,
    items: [
      {
        id: 'item',
        state: ItemState.Completed,
        retryCount: 0,
        outcome,
        selection: {
          kind: SelectionKind.File,
          file: {
            id: 'item',
            name: 'item',
            path: '/item',
            size: 1_000 as FileResource['size'],
            modifiedTime: 1,
            mimeType: 'text/plain',
            parentId: 'root'
          }
        }
      }
    ]
  }
  state.progress = {
    completedCount: 1,
    failedCount: 0,
    skippedCount: 0,
    pendingCount: 0,
    totalBytes: 1_000,
    bytesTransferred: 1_000,
    transferRate: 0
  }
  state.executing = false
  state.pauseRequested = false
  state.measured = false
})

afterEach(() => {
  vi.clearAllMocks()
  resetPerf()
})

/** The report the run left, as a tab with `?perf=1` leaves one. */
function measured() {
  window.history.replaceState({}, '', '/?perf=1')
  beginPerfRun()
  perfMeter().begin('file', { adapter: 'drive' }, { trace: 'a-file' }).end()
  finishPerfRun()
  state.measured = true
}

it('renders the run that a finished snapshot describes, not an empty card', async () => {
  const { container } = await render(
    <MemoryRouter>
      <TransferProgress />
    </MemoryRouter>
  )
  await expect.element(page.getByText('Import complete')).toBeVisible()
  await expect.element(page.getByText('/item')).toBeVisible()
  expect(
    page
      .getByRole('progressbar', { name: 'Confirmed files' })
      .element()
      .getAttribute('aria-valuenow')
  ).toBe('100')
  // A finished run offers the next import, and has nothing to pause.
  await expect
    .element(page.getByRole('button', { name: 'Start another import' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Pause import' }))
    .not.toBeInTheDocument()
  // Nothing is arriving, so there is nothing to keep the tab open for.
  await expect
    .element(page.getByText(/Keep this tab open/))
    .not.toBeInTheDocument()
  expect(container.querySelector('[data-slot="region-swap"]')).toBeTruthy()
})

/**
 * The report answers for the run that just ended, so it is offered where that run
 * ends — and a tab that was not measuring is not offered a file it cannot make.
 */
it('offers the finished run’s report to a tab that measured it', async () => {
  measured()
  await render(
    <MemoryRouter>
      <TransferProgress />
    </MemoryRouter>
  )
  await expect
    .element(page.getByRole('button', { name: 'Download performance report' }))
    .toBeVisible()
})

it('offers nothing to a tab that was not measuring', async () => {
  await render(
    <MemoryRouter>
      <TransferProgress />
    </MemoryRouter>
  )
  await expect
    .element(page.getByRole('button', { name: 'Download performance report' }))
    .not.toBeInTheDocument()
  await expect
    .element(page.getByRole('button', { name: 'Start another import' }))
    .toBeVisible()
})

/**
 * A screen is mounted before the copy runs and stays mounted while it does, so the
 * offer has to follow the run's own end rather than a value read once.
 */
it('offers the report when the run ends under a screen that was already open', async () => {
  state.executing = true
  state.measured = false
  const { rerender } = await render(
    <MemoryRouter>
      <TransferProgress />
    </MemoryRouter>
  )
  await expect
    .element(page.getByRole('button', { name: 'Download performance report' }))
    .not.toBeInTheDocument()

  // The copy ends: the run slice says it is no longer executing, and that it left a
  // report.
  measured()
  state.executing = false
  await rerender(
    <MemoryRouter>
      <TransferProgress />
    </MemoryRouter>
  )
  await expect
    .element(page.getByRole('button', { name: 'Download performance report' }))
    .toBeVisible()
})
