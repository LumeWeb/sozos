import { StrictMode } from 'react'
import { act } from '@/__tests__/test-utils/act'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { createTransferStorage, writeStoredCheckpoint } from '@sozos/persist'
import type * as persist from '@sozos/persist'
import type { CloudProvider } from '@sozos/cloud'
import type { AuthSession, FileWriter } from '@sozos/contracts'
import {
  ExecutionStatus,
  PlanMechanism,
  Placement,
  type FileResource,
  type EndpointBinding,
  type TransferCheckpoint
} from '@sozos/contracts'
import { TransferCoordinator, browserJobLease } from '@sozos/transfer'
import { SiaStorageWriter } from '@sozos/sia-storage'
import { MigrationProvider, useMigration } from '@/context'
import { ReviewDialog } from '@/components/steps/review/ReviewDialog'
import { installTestLocks } from '@/__tests__/test-utils/locks'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'
import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
vi.mock('@sozos/persist', async (importOriginal) => {
  const actual = await importOriginal<typeof persist>()
  const storage = await actual.createTransferStorage('test')
  return {
    ...actual,
    createTransferStorage: async () => ({
      ...storage,
      dispose: async () => {}
    })
  }
})
function collect() {
  const logs = createLogRecorder()
  configureSync({
    sinks: { logs: logs.sink },
    loggers: [
      { category: ['logtape', 'meta'], sinks: [] },
      { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
    ]
  })
  return logs
}
let context: ReturnType<typeof useMigration>
let restore: (() => void) | undefined
function Probe() {
  context = useMigration()
  return null
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
const sourceBinding: EndpointBinding = {
  adapter: 'source',
  deployment: 'https://source.invalid',
  principal: 'reader',
  namespace: 'drive',
  root: 'root'
}
const destination: EndpointBinding = {
  adapter: 'target',
  deployment: 'https://target.invalid',
  principal: 'writer',
  namespace: 'app',
  root: 'objects'
}
const session: AuthSession = {
  accessToken: 'synthetic',
  scopes: [],
  expiresAt: 1
}
const file = (id: string): FileResource => ({
  id,
  name: id,
  path: `/${id}`,
  size: 1 as FileResource['size'],
  modifiedTime: 1,
  mimeType: 'text/plain',
  parentId: 'root'
})
function ReadyReview() {
  const c = useMigration()
  return c.engine ? <ReviewDialog open onOpenChange={() => {}} /> : null
}
async function setup(
  strict = false,
  descriptor?: FileWriter['describe'],
  // A dialog with no StrictMode around it: a doubled effect makes a fixture whose
  // second answer differs from its first unreadable.
  withDialog = strict
) {
  const source = {
    name: 'source',
    capabilities: { supportsRangeRequests: false },
    describe: vi.fn(async () => sourceBinding),
    getMetadata: vi.fn(async (id: string) => file(id)),
    readFile: vi.fn(
      async () =>
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(Uint8Array.of(65))
            c.close()
          }
        })
    )
  } as unknown as CloudProvider
  const target = new SiaStorageWriter()
  vi.spyOn(target, 'describe').mockImplementation(
    descriptor ?? (async () => destination)
  )
  vi.spyOn(target, 'inspectExisting').mockResolvedValue([])
  vi.spyOn(target, 'writeFile').mockImplementation(async (path: string) => ({
    success: true,
    path
  }))
  const storage = await createTransferStorage('test')
  const engine = new TransferCoordinator(storage, browserJobLease)
  const content = (
    <MigrationProvider>
      <Probe />
      {withDialog && <ReadyReview />}
    </MigrationProvider>
  )
  const view = await render(
    <MemoryRouter>
      {strict ? <StrictMode>{content}</StrictMode> : content}
    </MemoryRouter>
  )
  restore = installTestLocks()
  await act(async () => {
    context.openSource({ provider: source, auth: session })
    context.openDestination({
      writer: target,
      sdk: { writePacked: vi.fn() },
      engine
    })
    context.setSelectedFiles([file('A')])
  })
  return { source, target, engine, view }
}
afterEach(async () => {
  resetSync()
  restore?.()
  await (await createTransferStorage('test')).clear()
})
it('shows saved-import access after a fresh review persists its checkpoint', async () => {
  await setup()
  expect(context.hasSavedImports).toBe(false)
  await act(async () => {
    await context.prepareMigration()
  })
  await vi.waitFor(() => expect(context.hasSavedImports).toBe(true))
})

for (const oldFails of [false, true])
  it(`keeps B executable when B resolves before obsolete A (A fails=${oldFails})`, async () => {
    const { source } = await setup()
    const pending = deferred<EndpointBinding>()
    vi.mocked(source.describe!).mockImplementationOnce(() => pending.promise)
    let a!: Promise<void>
    act(() => {
      a = context.prepareMigration()
    })
    await act(async () => {
      context.setSelectedFiles([file('B')])
    })
    await act(async () => {
      await context.prepareMigration()
    })
    const bId = context.migrationPlan!.id
    expect(context.migrationPlan!.items[0]!.selection.file.id).toBe('B')
    await act(async () => {
      if (oldFails) pending.reject(new Error('obsolete A failed'))
      else pending.resolve(sourceBinding)
      await a
    })
    expect(context.migrationPlan!.id).toBe(bId)
    expect(context.migrationPlan!.items[0]!.selection.file.id).toBe('B')
    await act(async () => {
      await context.startMigration()
    })
    // Every read this start made was B: the superseded A never reached the
    // bytes. The reader also receives the revision review recorded, which this
    // file does not have.
    const read = vi.mocked(source.readFile).mock.calls.map(([id]) => id)
    expect(read.length).toBeGreaterThan(0)
    expect(read.every((id) => id === 'B')).toBe(true)
  })
it('coalesces actual StrictMode review effects with a delayed, non-overlapping destination descriptor', async () => {
  const pending = deferred<EndpointBinding>()
  let busy = false
  const describe = vi.fn(async () => {
    if (busy) throw new Error('A Sia operation is already in progress')
    busy = true
    try {
      return await pending.promise
    } finally {
      busy = false
    }
  })
  await setup(true, describe)
  await vi.waitFor(() => expect(describe).toHaveBeenCalled())
  expect(describe).toHaveBeenCalledTimes(1)
  await act(async () => {
    pending.resolve(destination)
  })
  await vi.waitFor(() =>
    expect(
      (
        page
          .getByRole('button', { name: /^Start import/ })
          .element() as HTMLButtonElement
      ).disabled
    ).toBe(false)
  )
  expect(describe).toHaveBeenCalledTimes(1)
  await expect
    .element(page.getByText(/already in progress/))
    .not.toBeInTheDocument()
  expect(context.migrationPlan!.items[0]!.selection.file.id).toBe('A')
})
for (const change of ['source', 'target', 'sdk', 'engine', 'auth', 'reset'])
  it(`invalidates pending review on ${change} changes without another prepare call`, async () => {
    const { source, target, engine } = await setup()
    const pending = deferred<EndpointBinding>()
    vi.mocked(source.describe!).mockImplementationOnce(() => pending.promise)
    let work!: Promise<void>
    act(() => {
      work = context.prepareMigration()
    })
    await act(async () => {
      if (change === 'source')
        context.openSource({ provider: { ...source }, auth: session })
      if (change === 'target' || change === 'sdk' || change === 'engine')
        context.openDestination({
          writer: change === 'target' ? new SiaStorageWriter() : target,
          sdk: { writePacked: vi.fn() },
          engine:
            change === 'engine'
              ? new TransferCoordinator(
                  await createTransferStorage('test'),
                  browserJobLease
                )
              : engine
        })
      if (change === 'auth')
        context.openSource({
          provider: source,
          auth: { accessToken: 'new synthetic', scopes: [], expiresAt: 1 }
        })
      if (change === 'reset') context.dismissIncompleteMigration()
    })
    await act(async () => {
      pending.resolve(sourceBinding)
      await work
    })
    expect(context.migrationPlan).toBeNull()
    expect(engine.isActive()).toBe(false)
  })
it('does not overwrite restored intent when an old preparation settles', async () => {
  const saved: TransferCheckpoint = {
    version: 0,
    jobId: 'saved',
    status: ExecutionStatus.Paused,
    savedAt: 1,
    lastCompletedIndex: -1,
    plan: {
      id: 'saved',
      items: [],
      totalSize: 0,
      itemCount: 0,
      createdAt: 1,
      updatedAt: 1,
      mechanism: PlanMechanism.Bytes,
      placement: Placement.PreservePath,
      source: sourceBinding,
      destination: destination
    },
    progress: {
      pendingCount: 0,
      unknownCount: 0,
      completedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      bytesTransferred: 0,
      totalBytes: 0,
      transferRate: 0
    }
  }
  await writeStoredCheckpoint(await createTransferStorage('test'), {
    plan: saved.plan,
    status: saved.status,
    savedAt: saved.savedAt,
    writePlan: true,
    dirty: saved.plan.items.map((_, index) => index)
  })
  const { source } = await setup()
  await vi.waitFor(() => expect(context.hasIncompleteMigration).toBe(true))
  const pending = deferred<EndpointBinding>()
  vi.mocked(context.sourceProvider!.describe!).mockImplementationOnce(
    () => pending.promise
  )
  let work!: Promise<void>
  act(() => {
    work = context.prepareMigration()
  })
  await act(async () => {
    await context.beginResume()
  })
  await act(async () => {
    pending.resolve(sourceBinding)
    await work
  })
  expect(context.migrationPlan!.id).toBe('saved')
  expect(context.isResuming).toBe(true)
  expect(source.readFile).not.toHaveBeenCalled()
})
for (const oldFails of [false, true])
  it(`serializes destination descriptors for different snapshots, obsolete error=${oldFails}`, async () => {
    const { target } = await setup()
    const aDescriptor = deferred<EndpointBinding>()
    const bDescriptor = deferred<EndpointBinding>()
    let busy = false
    let count = 0
    const describe = vi.fn(async () => {
      if (busy) throw new Error('A Sia operation is already in progress')
      busy = true
      try {
        return await (++count === 1 ? aDescriptor.promise : bDescriptor.promise)
      } finally {
        busy = false
      }
    })
    target.describe = describe
    let a!: Promise<void>, b!: Promise<void>
    act(() => {
      a = context.prepareMigration()
    })
    await vi.waitFor(() => expect(describe).toHaveBeenCalledTimes(1))
    await act(async () => {
      context.setSelectedFiles([file('B')])
    })
    act(() => {
      b = context.prepareMigration()
      void b.catch(() => {})
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(describe).toHaveBeenCalledTimes(1)
    await act(async () => {
      if (oldFails) aDescriptor.reject(new Error('obsolete descriptor failed'))
      else aDescriptor.resolve(destination)
      await a
    })
    await vi.waitFor(() => expect(describe).toHaveBeenCalledTimes(2))
    await act(async () => {
      bDescriptor.resolve(destination)
      await b
    })
    expect(context.migrationPlan!.items[0]!.selection.file.id).toBe('B')
  })
it('ignores a captured obsolete prepare closure without clearing current reviewed intent', async () => {
  const { engine } = await setup()
  const prepare = vi.spyOn(engine, 'prepareBytes')
  const oldPrepare = context.prepareMigration
  await act(async () => {
    context.setSelectedFiles([file('B')])
  })
  await act(async () => {
    await context.prepareMigration()
  })
  const currentId = context.migrationPlan!.id
  await act(async () => {
    await oldPrepare()
  })
  expect(prepare).toHaveBeenCalledTimes(1)
  expect(context.migrationPlan!.id).toBe(currentId)
})
it('suppresses obsolete preparation errors after the owning context unmounts', async () => {
  const { source, view } = await setup()
  const pending = deferred<EndpointBinding>()
  vi.mocked(source.describe!).mockImplementationOnce(() => pending.promise)
  let work!: Promise<void>
  act(() => {
    work = context.prepareMigration()
  })
  await view.unmount()
  pending.reject(new Error('unmounted preparation'))
  await expect(work).resolves.toBeUndefined()
  expect(source.readFile).not.toHaveBeenCalled()
})

it('records why a review could not be prepared', async () => {
  const logs = collect()
  await setup(true, async () => {
    throw new Error('network error')
  })
  await expect
    .element(page.getByText(/Review couldn’t be prepared: network error/))
    .toBeVisible()
  // The sentence on screen is the only other record of this failure, and a report
  // of it names nothing a reader can act on.
  logs.assertLogged({
    category: 'sozos.app.ui',
    level: 'warning',
    properties: { reason: 'Error: network error' }
  })
})

it('asks for the review again after a preparation failure', async () => {
  const descriptor = vi
    .fn()
    .mockRejectedValueOnce(new Error('network error'))
    .mockResolvedValue(destination)
  await setup(false, descriptor, true)
  await expect
    .element(page.getByText(/Review couldn’t be prepared: network error/))
    .toBeVisible()
  await page.getByRole('button', { name: 'Try again' }).click()
  // The selection is thousands of files, so a failure that can be asked again is the
  // difference between a wait and choosing everything a second time.
  await vi.waitFor(() => expect(context.migrationPlan).not.toBeNull())
  await expect
    .element(page.getByText(/Review couldn’t be prepared/))
    .not.toBeInTheDocument()
})

it('clears the refusal before asking for the review again', async () => {
  const second = deferred<EndpointBinding>()
  const descriptor = vi
    .fn()
    .mockRejectedValueOnce(new Error('network error'))
    .mockImplementation(() => second.promise)
  await setup(false, descriptor, true)
  await expect
    .element(page.getByText(/Review couldn’t be prepared: network error/))
    .toBeVisible()
  await page.getByRole('button', { name: 'Try again' }).click()
  // The refusal describes the ask that failed. While the new one is running it is
  // stale, and a screen that keeps it up says the retry did nothing.
  await expect
    .element(page.getByText(/Review couldn’t be prepared/))
    .not.toBeInTheDocument()
  await vi.waitFor(() =>
    expect(
      document.querySelector('[data-slot="review-activity"]')
    ).not.toBeNull()
  )
  await act(async () => {
    second.resolve(destination)
  })
  await vi.waitFor(() => expect(context.migrationPlan).not.toBeNull())
})
