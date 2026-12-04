import { afterEach, expect, it, vi } from 'vitest'
import { useRef } from 'react'
import { MemoryRouter } from 'react-router-dom'
import type { SiaPackedWriter } from '@sozos/contracts'
import type { SiaStorageWriter } from '@sozos/sia-storage'
import type { TransferCoordinator } from '@sozos/transfer'
import { render, renderHook } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'
import { DestinationCard } from '@/components/steps/destination/DestinationCard'
import { useMigrationDestination } from '@/context/migration/destination'
import type { RunSlice } from '@/context/migration/run'
import type { SelectionSlice } from '@/context/migration/selection'
import { registerAllPlugins } from '@/plugins'

const boundary = vi.hoisted(() => ({
  generate: vi.fn(
    async () => 'one two three four five six seven eight nine ten eleven twelve'
  ),
  begin: vi.fn(async () => 'https://provider.example/approve'),
  wait: vi.fn(async () => {}),
  finish: vi.fn(async () => {}),
  cancel: vi.fn(async () => {}),
  leaveResume: vi.fn(async () => {}),
  resuming: false,
  destinationWriter: null as null | { getAppMeta: () => { name: string } },
  plan: null as null | { destination: { deployment: string } }
}))
vi.mock('@/context', () => ({
  useMigration: () => ({
    destinationWriter: boundary.destinationWriter,
    generateRecoveryPhrase: boundary.generate,
    beginTargetAccess: boundary.begin,
    waitForTargetApproval: boundary.wait,
    completeTargetAccess: boundary.finish,
    cancelTargetAccess: boundary.cancel,
    leaveResume: boundary.leaveResume,
    isResuming: boundary.resuming,
    sourceProvider: null,
    migrationPlan: boundary.plan
  })
}))
registerAllPlugins()

/** A row in the storage-provider group; the destination app carries the same name. */
function providerRow(name: RegExp) {
  return page
    .getByRole('group', { name: 'Storage providers' })
    .getByRole('button', { name })
}

/** Walk the card to the approval dialog, which is the screen a route exit leaves. */
async function openApproval() {
  await userEvent.click(providerRow(/Sia Storage/i))
  await userEvent.click(
    page.getByRole('button', { name: 'Use an existing account' })
  )
  await userEvent.click(page.getByRole('button', { name: 'Request approval' }))
}

/** The run slice a live import hands the destination: it is running until it says otherwise. */
function fakeRun(cancelImport: () => Promise<unknown>): RunSlice {
  return {
    isRunning: () => true,
    cancelImport,
    clearTransferJob: vi.fn()
  } as unknown as RunSlice
}

function fakeEngine(isActive: () => boolean): TransferCoordinator {
  return { isActive, interrupt: vi.fn() } as unknown as TransferCoordinator
}

/** A session opened whole, as the approval opens it. */
function session(engine: TransferCoordinator) {
  return {
    writer: {} as SiaStorageWriter,
    sdk: {} as SiaPackedWriter,
    engine
  }
}

async function mountDestination(run: RunSlice) {
  return renderHook(() => {
    const runRef = useRef<RunSlice | null>(run)
    const selection = useRef<SelectionSlice | null>(null)
    return useMigrationDestination({
      isResuming: false,
      selection,
      run: runRef
    })
  })
}

afterEach(async () => {
  await Promise.resolve()
  vi.clearAllMocks()
  vi.restoreAllMocks()
  boundary.wait.mockReset()
  boundary.wait.mockResolvedValue(undefined)
  boundary.resuming = false
  boundary.destinationWriter = null
  boundary.plan = null
})

it('leaves the run alone when the account screen goes away', async () => {
  const view = await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  await openApproval()
  await view.unmount()
  await Promise.resolve()
  expect(boundary.cancel).toHaveBeenCalledOnce()
  // No option: the cleanup is not a request to stop the copy the session holds.
  expect(boundary.cancel.mock.calls[0]).toEqual([])
})

it('asks for the run to end when the person chooses another app', async () => {
  boundary.destinationWriter = { getAppMeta: () => ({ name: 'Sia Storage' }) }
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  await userEvent.click(
    page.getByRole('button', { name: 'Choose another app' })
  )
  expect(boundary.cancel).toHaveBeenCalledOnce()
  expect(boundary.cancel).toHaveBeenCalledWith({ cancelRun: true })
})

it('refuses to close a live session unless the caller asks for the run to end', async () => {
  const cancelImport = vi.fn(async () => {})
  const engine = fakeEngine(() => true)
  const view = await mountDestination(fakeRun(cancelImport))
  await view.act(() => view.result.current.openDestination(session(engine)))
  expect(view.result.current.engine).toBe(engine)
  await expect(view.result.current.cancelTargetAccess()).rejects.toThrow(
    'Cannot disconnect while an import is in progress'
  )
  expect(cancelImport).not.toHaveBeenCalled()
})

it('ends the run first and then closes when the switch asks for it', async () => {
  let active = true
  const cancelImport = vi.fn(async () => {
    active = false
  })
  const engine = fakeEngine(() => active)
  const view = await mountDestination(fakeRun(cancelImport))
  await view.act(() => view.result.current.openDestination(session(engine)))
  await view.act(() =>
    view.result.current.cancelTargetAccess({ cancelRun: true })
  )
  expect(cancelImport).toHaveBeenCalledOnce()
  expect(view.result.current.engine).toBeNull()
  expect(view.result.current.destinationWriter).toBeNull()
})

it('still refuses when the run is writing after the wait', async () => {
  const cancelImport = vi.fn(async () => {})
  const engine = fakeEngine(() => true)
  const view = await mountDestination(fakeRun(cancelImport))
  await view.act(() => view.result.current.openDestination(session(engine)))
  await expect(
    view.result.current.cancelTargetAccess({ cancelRun: true })
  ).rejects.toThrow('Cannot disconnect while an import is still writing')
  expect(cancelImport).toHaveBeenCalledOnce()
  expect(view.result.current.engine).toBe(engine)
})
