// The lease and the durable record: only one tab, and a rerun rereads what
// the last run left.
import { SiaStorageWriter } from '@sozos/sia-storage'
import { readStoredCheckpoint } from '@sozos/persist'
import { createStorage } from 'unstorage'
import memoryDriver from 'unstorage/drivers/memory'
import { TransferCoordinator, browserJobLease } from '..'
import {
  corruptHeader,
  corruptPlan,
  jobRecords,
  recordKey
} from './test-records'
import { controlledLease, fixture } from './test-fixture'
import {
  NOT_COMMITTED,
  ExecutionStatus,
  SelectionKind,
  ItemState,
  OUTCOME
} from '@sozos/contracts'
import type {
  FileReader,
  FileResource,
  TransferCheckpoint
} from '@sozos/contracts'
import { expect, it, vi } from 'vitest'

it('excludes a second direct library engine for the same durable job', async () => {
  const f = await fixture()
  let settle!: () => void
  vi.mocked(f.target.writeFile).mockImplementation(async (path) => {
    await new Promise<void>((r) => {
      settle = r
    })
    return { success: true, path }
  })
  const first = f.engine.executeBytes(f.plan, f.source, f.target)
  await vi.waitFor(() => expect(settle).toBeDefined())
  const other = new TransferCoordinator(f.storage, f.lease)
  try {
    await expect(
      other.executeBytes(f.plan, f.source, f.target)
    ).rejects.toThrow('another tab')
  } finally {
    settle()
    await first
  }
  expect(f.target.writeFile).toHaveBeenCalledTimes(1)
})
for (const change of ['removed', 'completed', 'intent'])
  it(`rereads ${change} durable work instead of recreating/replaying it`, async () => {
    const f = await fixture()
    if (change === 'removed')
      await f.storage.removeItem(`transfer:${f.plan.id}`)
    else {
      if (change === 'completed')
        await corruptHeader(f.storage, f.plan.id, {
          status: ExecutionStatus.Completed
        })
      else
        await corruptPlan(f.storage, f.plan.id, (stored) => {
          stored.items[0].selection.file.revision = 'changed'
        })
    }
    await expect(
      f.engine.executeBytes(f.plan, f.source, f.target)
    ).rejects.toThrow()
    expect(f.source.readFile).not.toHaveBeenCalled()
  })
it('acks each outcome before a second item receives payload/write admission', async () => {
  const f = await fixture(2)
  vi.mocked(f.target.writeFile).mockImplementation(async (path) => {
    const saved = (await readStoredCheckpoint(
      f.storage,
      f.plan.id
    )) as TransferCheckpoint | null
    if (path === '/a1') expect(saved!.plan.items[0]!.state).toBe('completed')
    expect(
      saved!.plan.items.find(
        (i) =>
          i.selection.kind === SelectionKind.File &&
          i.selection.file.path === path
      )!.state
    ).toBe('in_progress')
    return { success: true, path }
  })
  const result = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(result.every((r) => r.success)).toBe(true)
})
it('does not retry a destination failure on retryable=true without explicit no-effect evidence', async () => {
  const f = await fixture()
  vi.mocked(f.target.writeFile).mockResolvedValue({
    success: false,
    path: '/a0',
    retryable: true,
    error: 'reply lost',
    acknowledgedObjectIds: ['ack']
  })
  vi.useFakeTimers()
  try {
    const work = f.engine.executeBytes(f.plan, f.source, f.target)
    await vi.advanceTimersByTimeAsync(15000)
    await work
  } finally {
    vi.useRealTimers()
  }
  expect(f.target.writeFile).toHaveBeenCalledTimes(1)
})
it('keeps durable writing quarantine when outcome persistence fails and admits no next write', async () => {
  const f = await fixture(2)
  const save = f.storage.setItem.bind(f.storage)
  vi.spyOn(f.storage, 'setItem').mockImplementation(async (key, value) => {
    if (
      key === recordKey(f.plan.id) &&
      (value as { state?: string }).state === ItemState.Completed
    )
      throw new Error('outcome save failed')
    return save(key, value)
  })
  await expect(
    f.engine.executeBytes(f.plan, f.source, f.target)
  ).rejects.toThrow('outcome save failed')
  expect(f.target.writeFile).toHaveBeenCalledTimes(1)
  expect(
    ((await readStoredCheckpoint(f.storage, f.plan.id)) as TransferCheckpoint)!
      .plan.items[0]!.state
  ).toBe('in_progress')
})
it('isolates subscriber failures and publishes zero-byte terminal success from durable outcomes', async () => {
  const f = await fixture()
  f.engine.subscribe(() => {
    throw new Error('subscriber bug')
  })
  const result = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(result[0]!.success).toBe(true)
  expect(f.engine.getSnapshot()!.status).toBe('completed')
  expect(f.engine.getSnapshot()!.progress.totalBytes).toBe(0)
  expect(Object.isFrozen(f.engine.getSnapshot()!.plan.items)).toBe(true)
})
it('does not mutate caller intent and defaults to unavailable without Web Locks', async () => {
  const f = await fixture()
  const reviewed = structuredClone(f.plan)
  await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(f.plan).toEqual(reviewed)
  const unsafe = new TransferCoordinator(f.storage, browserJobLease)
  vi.stubGlobal('navigator', {})
  try {
    await expect(
      unsafe.executeBytes(f.plan, f.source, f.target)
    ).rejects.toThrow('Web Locks')
  } finally {
    vi.unstubAllGlobals()
  }
})
it('stops after readonly preflight without opening payload when interrupted', async () => {
  const f = await fixture()
  vi.mocked(f.source.getMetadata).mockImplementation(async (id) => {
    f.engine.interrupt()
    return {
      id,
      name: 'a0',
      path: '/a0',
      size: 0 as FileResource['size'],
      modifiedTime: 1,
      mimeType: 'text/plain',
      parentId: 'root'
    }
  })
  await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.engine.getSnapshot()!.status).toBe('interrupted')
})
it('rejects contradictory no-effect evidence with acknowledged IDs instead of replaying it', async () => {
  const f = await fixture()
  await corruptPlan(f.storage, f.plan.id, (stored) => {
    Object.assign(stored.items[0], {
      state: ItemState.Failed,
      retryable: true,
      outcome: { kind: OUTCOME.knownNotCommitted, reason: 'claimed safe' },
      acknowledgedObjectIds: ['already']
    })
  })
  await expect(
    f.engine.executeBytes(f.plan, f.source, f.target)
  ).rejects.toThrow(/Invalid.*saved import/)
  expect(f.target.writeFile).not.toHaveBeenCalled()
})
it('holds the lease until an admitted write settles after interruption, leaving pending work interrupted', async () => {
  const f = await fixture(2)
  let settle!: () => void
  vi.mocked(f.target.writeFile).mockImplementation(async (path) => {
    await new Promise<void>((r) => {
      settle = r
    })
    return { success: true, path }
  })
  const work = f.engine.executeBytes(f.plan, f.source, f.target)
  await vi.waitFor(() => expect(settle).toBeDefined())
  f.engine.interrupt()
  const other = new TransferCoordinator(f.storage, f.lease)
  await expect(other.executeBytes(f.plan, f.source, f.target)).rejects.toThrow(
    'another tab'
  )
  expect(f.engine.isActive()).toBe(true)
  settle()
  await work
  expect(f.engine.getSnapshot()!).toMatchObject({
    status: ExecutionStatus.Interrupted,
    durable: true,
    progress: { completedCount: 1, pendingCount: 1 }
  })
  expect(f.target.writeFile).toHaveBeenCalledTimes(1)
})
it('pauses between settled writes and never reports zero-total pending work complete', async () => {
  const f = await fixture(2)
  vi.mocked(f.target.writeFile).mockImplementation(async (path) => {
    f.engine.pause()
    return { success: true, path }
  })
  const work = f.engine.executeBytes(f.plan, f.source, f.target)
  await vi.waitFor(() =>
    expect(f.engine.getSnapshot()?.status === ExecutionStatus.Paused).toBe(true)
  )
  expect(f.engine.getSnapshot()!.progress).toMatchObject({
    totalBytes: 0,
    completedCount: 1,
    pendingCount: 1
  })
  expect(f.target.writeFile).toHaveBeenCalledTimes(1)
  f.engine.interrupt()
  await work
  expect(f.engine.getSnapshot()!.status).toBe('interrupted')
})
it('quarantines lease-loss writes with observed IDs, never releasing exclusion before their promise settles', async () => {
  const f = await fixture(2)
  let settle!: () => void
  vi.mocked(f.target.writeFile).mockImplementationOnce(async (path) => {
    await new Promise<void>((r) => {
      settle = r
    })
    return { success: true, path, objectId: 'observed' }
  })
  const work = f.engine.executeBytes(f.plan, f.source, f.target)
  void work.catch(() => {})
  await vi.waitFor(() => expect(settle).toBeDefined())
  f.lease.loss.abort(new Error('lost'))
  expect(f.engine.isActive()).toBe(true)
  await expect(
    new TransferCoordinator(f.storage, f.lease).executeBytes(
      f.plan,
      f.source,
      f.target
    )
  ).rejects.toThrow('another tab')
  settle()
  await expect(work).rejects.toThrow('Lease lost')
  expect(f.engine.getSnapshot()!).toMatchObject({
    status: ExecutionStatus.NeedsReconciliation,
    durable: false,
    plan: {
      items: [
        expect.objectContaining({
          objectId: 'observed',
          outcome: { kind: OUTCOME.unknown }
        }),
        expect.anything()
      ]
    }
  })
  expect(
    ((await readStoredCheckpoint(f.storage, f.plan.id)) as TransferCheckpoint)!
      .plan.items[0]!.state
  ).toBe('in_progress')
  await new TransferCoordinator(f.storage, controlledLease()).executeBytes(
    f.plan,
    f.source,
    f.target
  )
  expect(
    vi.mocked(f.target.writeFile).mock.calls.map((call) => call[0])
  ).toEqual(['/a0', '/a1'])
})
for (const change of ['removed', 'completed', 'intent'])
  it(`captures immutable review before waiting for the lease and reads ${change} only after acquisition`, async () => {
    const f = await fixture()
    let enter!: () => void
    const gate = new Promise<void>((r) => {
      enter = r
    })
    const engine = new TransferCoordinator(f.storage, {
      async withExclusive(id, use) {
        await gate
        return f.lease.withExclusive(id, use)
      }
    })
    const work = engine.executeBytes(f.plan, f.source, f.target)
    if (change === 'removed')
      await f.storage.removeItem(`transfer:${f.plan.id}`)
    else {
      if (change === 'completed')
        await corruptHeader(f.storage, f.plan.id, {
          status: ExecutionStatus.Completed
        })
      else {
        await corruptPlan(f.storage, f.plan.id, (stored) => {
          stored.items[0].selection.file.revision = 'mutated'
        })
        f.plan.items[0]!.selection.file.revision = 'mutated'
      }
    }
    enter()
    await expect(work).rejects.toThrow()
    expect(f.target.writeFile).not.toHaveBeenCalled()
  })
it('retries only an explicitly no-effect rejection and commits all zero-byte entries', async () => {
  const f = await fixture(2)
  vi.mocked(f.target.writeFile).mockResolvedValueOnce({
    success: false,
    effect: 'not-committed',
    retryable: true,
    path: '/a0',
    error: 'explicit preflight denial'
  })
  vi.useFakeTimers()
  try {
    const work = f.engine.executeBytes(f.plan, f.source, f.target)
    await vi.advanceTimersByTimeAsync(15000)
    expect((await work).every((r) => r.success)).toBe(true)
  } finally {
    vi.useRealTimers()
  }
  expect(f.target.writeFile).toHaveBeenCalledTimes(3)
  expect(f.engine.getSnapshot()!).toMatchObject({
    status: ExecutionStatus.Completed,
    progress: { completedCount: 2, totalBytes: 0, bytesTransferred: 0 }
  })
})
it('creates an explicit empty-job no-op success without positive payload counts', async () => {
  const f = await fixture(0)
  expect(await f.engine.executeBytes(f.plan, f.source, f.target)).toEqual([])
  expect(f.engine.getSnapshot()!.status).toBe('completed')
  expect(f.target.writeFile).not.toHaveBeenCalled()
})
it('quarantines thrown/lost replies and never replays them on the next library invocation', async () => {
  const f = await fixture()
  vi.mocked(f.target.writeFile).mockRejectedValue(
    new Error('disposed after possible commit')
  )
  await f.engine.executeBytes(f.plan, f.source, f.target)
  await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(f.target.writeFile).toHaveBeenCalledTimes(1)
  expect(f.engine.getSnapshot()!.plan.items[0]!.outcome?.kind).toBe('unknown')
})
it('exposes persistence warnings with no durable success and fresh reload quarantines the old attempt', async () => {
  const f = await fixture()
  const save = f.storage.setItem.bind(f.storage)
  const spy = vi
    .spyOn(f.storage, 'setItem')
    .mockImplementation(async (key, value) => {
      if (
        key === recordKey(f.plan.id) &&
        (value as Record<string, unknown>).state === ItemState.Completed
      )
        throw new Error('outcome acknowledgement failed')
      return save(key, value)
    })
  await expect(
    f.engine.executeBytes(f.plan, f.source, f.target)
  ).rejects.toThrow('outcome acknowledgement failed')
  expect(f.engine.getSnapshot()!).toMatchObject({
    durable: false,
    status: ExecutionStatus.NeedsReconciliation,
    warning: expect.stringContaining('Couldn’t save the upload result'),
    progress: { completedCount: 0 }
  })
  spy.mockRestore()
  await new TransferCoordinator(f.storage, f.lease).executeBytes(
    f.plan,
    f.source,
    f.target
  )
  expect(f.target.writeFile).toHaveBeenCalledTimes(1)
})
it('does not let mutating or asynchronous throwing observers alter persisted receipts', async () => {
  const f = await fixture()
  f.engine.subscribe((snapshot) => {
    const selection = snapshot.plan.items[0]!.selection
    if (selection.kind === SelectionKind.File) selection.file.name = 'tampered'
  })
  f.engine.subscribe(async () => {
    throw new Error('async observer')
  })
  await f.engine.executeBytes(f.plan, f.source, f.target)
  const cp = ((await readStoredCheckpoint(
    f.storage,
    f.plan.id
  )) as TransferCheckpoint)!
  const first = cp.plan.items[0]!
  expect(
    first.selection.kind === SelectionKind.File && first.selection.file.name
  ).toBe('a0')
  expect(cp.plan.items[0]!.outcome?.kind).toBe('committed')
})
it('does not replay a reset-to-pending entry carrying previous attempt/acknowledgement evidence', async () => {
  const f = await fixture()
  await corruptPlan(f.storage, f.plan.id, (stored) => {
    Object.assign(stored.items[0], {
      state: ItemState.Pending,
      retryable: true,
      attemptId: 'previous-attempt',
      acknowledgedObjectIds: ['observed']
    })
  })
  const before = await jobRecords(f.storage, f.plan.id)
  await expect(
    f.engine.executeBytes(f.plan, f.source, f.target)
  ).rejects.toThrow(/Invalid.*saved import/)
  expect(f.target.writeFile).not.toHaveBeenCalled()
  expect(await jobRecords(f.storage, f.plan.id)).toEqual(before)
})
it('new preparation cannot resurrect a removed job and cannot adopt its ID', async () => {
  const f = await fixture()
  await f.storage.removeItem(`transfer:${f.plan.id}`)
  const created = await f.engine.prepareBytes(
    f.source,
    f.target,
    f.plan.items.map((i) => i.selection.file)
  )
  expect(created.id).not.toBe(f.plan.id)
  await expect(
    f.engine.executeBytes(f.plan, f.source, f.target)
  ).rejects.toThrow('No saved import was found')
  expect(f.target.writeFile).not.toHaveBeenCalled()
})
it('rechecks preflight after a pause rather than opening bytes from an obsolete observation', async () => {
  const f = await fixture()
  const file = f.plan.items[0]!.selection.file
  vi.mocked(f.source.getMetadata)
    .mockImplementationOnce(async () => {
      f.engine.pause()
      return file
    })
    .mockResolvedValue({
      ...file,
      revision: 'new',
      size: 1 as FileResource['size']
    })
  const work = f.engine.executeBytes(f.plan, f.source, f.target)
  await vi.waitFor(() =>
    expect(f.engine.getSnapshot()?.status === ExecutionStatus.Paused).toBe(true)
  )
  f.engine.continue()
  await work
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.engine.getSnapshot()!.plan.items[0]!.outcome).toEqual({
    kind: OUTCOME.knownNotCommitted,
    reason: NOT_COMMITTED.freshReviewRequired
  })
})
it('honors interruption after durable attempt admission without opening payload and never calls it completed', async () => {
  const f = await fixture()
  f.engine.subscribe((s) => {
    if (s.plan.items[0]!.state === ItemState.InProgress) f.engine.interrupt()
  })
  await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.target.writeFile).not.toHaveBeenCalled()
  expect(f.engine.getSnapshot()!.status).toBe('interrupted')
})
it('asserts lease ownership again before payload access after attempt observers run', async () => {
  const f = await fixture()
  f.engine.subscribe((s) => {
    if (s.plan.items[0]!.state === ItemState.InProgress) f.lease.loss.abort()
  })
  await expect(
    f.engine.executeBytes(f.plan, f.source, f.target)
  ).rejects.toThrow('Lease lost')
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.target.writeFile).not.toHaveBeenCalled()
})
it('never replays acknowledged item outcomes when final summary persistence loses its acknowledgement', async () => {
  const f = await fixture()
  const save = f.storage.setItem.bind(f.storage)
  vi.spyOn(f.storage, 'setItem').mockImplementation(async (key, value) => {
    if (
      (value as unknown as TransferCheckpoint).status ===
      ExecutionStatus.Completed
    )
      throw new Error('summary acknowledgement failed')
    return save(key, value)
  })
  await expect(
    f.engine.executeBytes(f.plan, f.source, f.target)
  ).rejects.toThrow('Final status persistence failed')
  expect(f.engine.getSnapshot()!).toMatchObject({
    status: ExecutionStatus.Interrupted,
    durable: false,
    progress: { completedCount: 1, pendingCount: 0 }
  })
  await expect(
    new TransferCoordinator(f.storage, f.lease).executeBytes(
      f.plan,
      f.source,
      f.target
    )
  ).rejects.toThrow('completed')
  expect(f.target.writeFile).toHaveBeenCalledTimes(1)
})
it('classifies real Sia zero-byte rejection as known-not-committed without opening an SDK write or consuming bytes', async () => {
  const storage = createStorage({ driver: memoryDriver() })
  const engine = new TransferCoordinator(storage, controlledLease())
  const target = new SiaStorageWriter()
  const appId = Array.from(target.getAppMeta().id, (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
  const writePacked = vi.fn(async () => ({
    success: true as const,
    objectId: 'must-not-write'
  }))
  await target.initialize({
    describe: async () => ({
      adapter: 'sia-storage',
      deployment: 'https://example.invalid',
      principal: 'synthetic-account',
      namespace: appId,
      root: 'objects',
      applicationId: appId,
      credentialPublicId: 'synthetic-public-credential'
    }),
    inspectExisting: async () => [],
    writePacked
  })
  const large: FileResource = {
    id: 'large',
    name: 'large.bin',
    path: '/large.bin',
    size: 0 as FileResource['size'],
    modifiedTime: 1,
    mimeType: 'application/octet-stream',
    parentId: 'root'
  }
  const pull = vi.fn(() => {
    throw new Error('Zero-byte rejection must not consume payload')
  })
  const cancel = vi.fn()
  const source = {
    name: 'source',
    describe: async () => ({
      adapter: 'source',
      deployment: 'https://source.invalid',
      principal: 'synthetic-reader',
      namespace: 'drive',
      root: 'root'
    }),
    getMetadata: vi.fn(async () => large),
    readFile: vi.fn(
      async () =>
        new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 })
    )
  } as unknown as FileReader
  const writeFile = vi.spyOn(target, 'writeFile')
  const plan = await engine.prepareBytes(source, target, [large])
  const results = await engine.executeBytes(plan, source, target)
  expect(await writeFile.mock.results[0]!.value).toMatchObject({
    success: false,
    effect: 'not-committed',
    retryable: false,
    path: '/large.bin',
    error: expect.stringContaining('zero or invalid')
  })
  expect(results[0]!).toMatchObject({
    success: false,
    item: {
      outcome: {
        kind: OUTCOME.knownNotCommitted,
        reason: NOT_COMMITTED.destinationRejected
      },
      retryable: false
    }
  })
  expect(engine.getSnapshot()!).toMatchObject({
    status: ExecutionStatus.CompletedWithErrors,
    durable: true,
    progress: { unknownCount: 0, completedCount: 0 }
  })
  expect(writePacked).not.toHaveBeenCalled()
  expect(source.readFile).toHaveBeenCalledTimes(1)
  expect(pull).not.toHaveBeenCalled()
  expect(cancel).toHaveBeenCalledTimes(1)
})
it('stops on attempt-save failure after the initial running save, preserving the last acknowledged record', async () => {
  const f = await fixture(2)
  const save = f.storage.setItem.bind(f.storage)
  const attempted: Record<string, unknown>[] = []
  vi.spyOn(f.storage, 'setItem').mockImplementation(async (key, value) => {
    if (key !== recordKey(f.plan.id)) return save(key, value)
    const record = structuredClone(value) as Record<string, unknown>
    attempted.push(record)
    if (record.state === ItemState.InProgress)
      throw new Error('attempt acknowledgement failed')
    return save(key, value)
  })
  await expect(
    f.engine.executeBytes(f.plan, f.source, f.target)
  ).rejects.toThrow('attempt acknowledgement failed')
  // The pending record survives; the failed attempt record stays out of storage.
  expect(attempted.map((record) => record.state)).toEqual(['in_progress'])
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.target.writeFile).not.toHaveBeenCalled()
  const durable = (await readStoredCheckpoint(f.storage, f.plan.id))!
  expect(durable.plan.items[0]!.state).toBe('pending')
  expect(durable.plan.items[0]!.attemptId).toBeUndefined()
  expect(f.engine.getSnapshot()!).toMatchObject({
    durable: false,
    progress: { completedCount: 0 }
  })
})
