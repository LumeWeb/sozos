/** Pooled execution keeps per-item durability and only overlaps independent work. */
import { expect, it, vi } from 'vitest'
import { createStorage } from 'unstorage'
import memoryDriver from 'unstorage/drivers/memory'
import {
  delay,
  SelectionKind,
  OUTCOME,
  ExecutionStatus
} from '@sozos/contracts'
import { readStoredCheckpoint } from '@sozos/persist'
import { TransferCoordinator } from '..'
import { createTestLease } from './test-lease'
import type { FileReader, FileResource, FileWriter } from '@sozos/contracts'

async function fixture(
  count: number,
  concurrency?: number,
  reuse?: {
    engine: TransferCoordinator
    storage: ReturnType<typeof createStorage>
  },
  prefix = 'a'
) {
  const storage = reuse?.storage ?? createStorage({ driver: memoryDriver() })
  const engine =
    reuse?.engine ??
    new TransferCoordinator(storage, createTestLease(), {
      ...(concurrency === undefined ? {} : { concurrency })
    })
  const files = Array.from({ length: count }, (_, index): FileResource => ({
    id: prefix === 'a' ? String(index) : `${prefix}${index}`,
    name: `${prefix}${index}`,
    path: `/${prefix}${index}`,
    size: 4 as FileResource['size'],
    modifiedTime: 1,
    mimeType: 'text/plain',
    parentId: 'root'
  }))
  const binding = {
    adapter: 'source',
    deployment: 'https://example.invalid',
    principal: 'account',
    namespace: 'drive',
    root: 'root'
  }
  const source = {
    describe: vi.fn(async () => binding),
    getMetadata: vi.fn(async (id: string) =>
      files.find((file) => file.id === id)!
    ),
    readFile: vi.fn(
      async () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(Uint8Array.of(1, 2, 3, 4))
            controller.close()
          }
        })
    )
  } as unknown as FileReader
  const target = {
    describe: vi.fn(async () => binding),
    writeFile: vi.fn(async (path: string) => ({
      success: true,
      path,
      objectId: `object:${path}`
    }))
  } as unknown as FileWriter
  const plan = await engine.prepareBytes(source, target, files)
  return { storage, engine, source, target, plan, files }
}

/** Tracks how many writes are inside the destination at once. */
function trackOverlap(
  target: FileWriter,
  gate: (path: string) => Promise<void>
) {
  let active = 0
  let peak = 0
  const writeFile = vi.fn(async (path: string) => {
    active++
    peak = Math.max(peak, active)
    try {
      await gate(path)
      return { success: true as const, path, objectId: `object:${path}` }
    } finally {
      active--
    }
  })
  Object.assign(target, { writeFile })
  return { writeFile, peak: () => peak }
}

it('overlaps independent copies instead of waiting for each file', async () => {
  const f = await fixture(6, 3)
  const releases: (() => void)[] = []
  const tracking = trackOverlap(
    f.target,
    () => new Promise<void>((resolve) => releases.push(resolve))
  )
  const run = f.engine.executeBytes(f.plan, f.source, f.target)
  await vi.waitFor(() => expect(releases).toHaveLength(3))
  while (releases.length) releases.shift()!()
  await vi.waitFor(() => expect(releases).toHaveLength(3))
  while (releases.length) releases.shift()!()
  const results = await run
  expect(tracking.peak()).toBe(3)
  expect(results.every((result) => result.success)).toBe(true)
  expect(tracking.writeFile).toHaveBeenCalledTimes(6)
})

it('publishes where each file’s time went, for a pooled run as well', async () => {
  const f = await fixture(2)
  // A destination reads the stream it is given, which is what a read is timed to.
  Object.assign(f.target, {
    writeFile: vi.fn(
      async (path: string, data?: ReadableStream<Uint8Array>) => {
        await new Response(data).arrayBuffer()
        return { success: true as const, path, objectId: `object:${path}` }
      }
    )
  })
  await f.engine.executeBytes(f.plan, f.source, f.target)
  const timings = f.engine.getSnapshot()!.progress.timings ?? {}
  expect(Object.keys(timings)).toHaveLength(2)
  for (const entry of Object.values(timings)) {
    expect(entry.readMs).toBeTypeOf('number')
    expect(entry.totalMs).toBeTypeOf('number')
  }
})

it('drops the timings of a previous run instead of carrying them into the next', async () => {
  const f = await fixture(2)
  await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(
    Object.keys(f.engine.getSnapshot()!.progress.timings ?? {})
  ).toHaveLength(2)
  // A second transfer is not the first one's: its timings start empty rather than
  // keeping the entries of files it never touched.
  const first = Object.keys(f.engine.getSnapshot()!.progress.timings ?? {})
  const next = await fixture(1, undefined, f, 'b')
  await f.engine.executeBytes(next.plan, next.source, next.target)
  const keys = Object.keys(f.engine.getSnapshot()!.progress.timings ?? {})
  expect(keys).toHaveLength(1)
  expect(first).not.toContain(keys[0])
})

it('prepares another review without taking the running transfer’s timings away', async () => {
  const f = await fixture(2, 2)
  const gates: (() => void)[] = []
  Object.assign(f.target, {
    writeFile: vi.fn(
      async (path: string, data?: ReadableStream<Uint8Array>) => {
        await new Response(data).arrayBuffer()
        // Both files are inside the destination while the second review is prepared.
        await new Promise<void>((resolve) => gates.push(resolve))
        return { success: true as const, path, objectId: `object:${path}` }
      }
    )
  })
  const running = f.engine.executeBytes(f.plan, f.source, f.target)
  await delay(20)
  await f.engine.prepareBytes(f.source, f.target, f.files)
  // One write at a time: each lane reports when it is inside the destination.
  // oxlint-disable-next-line no-await-in-loop
  while (gates.length < 2) await delay(5)
  for (const release of gates) release()
  await running
  // A review being prepared is not a transfer starting: the files in flight keep the
  // start time their timing is measured from.
  expect(
    Object.keys(f.engine.getSnapshot()!.progress.timings ?? {})
  ).toHaveLength(2)
})

it('publishes a prepared review without the running transfer’s progress', async () => {
  const f = await fixture(2, 2)
  const gates: (() => void)[] = []
  Object.assign(f.target, {
    writeFile: vi.fn(
      async (path: string, data?: ReadableStream<Uint8Array>) => {
        await new Response(data).arrayBuffer()
        // The first file settles and the second waits, so the run holds a timing of
        // its own while the review is prepared.
        if (path === '/a1') await new Promise<void>((r) => gates.push(r))
        return { success: true as const, path, objectId: `object:${path}` }
      }
    )
  })
  const running = f.engine.executeBytes(f.plan, f.source, f.target)
  // oxlint-disable-next-line no-await-in-loop
  while (gates.length < 1) await delay(5)
  const preparing = await f.engine.prepareBytes(f.source, f.target, f.files)
  const snapshot = f.engine.getSnapshot()!
  expect(snapshot.plan.id).toBe(preparing.id)
  // The review has settled nothing: another transfer's timing, bar or block does not
  // describe it, and a person reviewing it would be reading about files they did not
  // select.
  expect(snapshot.progress.timings).toBeUndefined()
  expect(snapshot.progress.sending).toBeUndefined()
  expect(snapshot.progress.blockFailure).toBeUndefined()
  for (const release of gates) release()
  await running
})

it('runs exactly the lane count it was given, without a hidden ceiling', async () => {
  // The caller derives lanes from the device and the destination's cost per
  // upload. A clamp here would silently shrink a considered number.
  const f = await fixture(12, 10)
  const releases: (() => void)[] = []
  const tracking = trackOverlap(
    f.target,
    () => new Promise<void>((resolve) => releases.push(resolve))
  )
  const run = f.engine.executeBytes(f.plan, f.source, f.target)
  await vi.waitFor(() => expect(releases).toHaveLength(10))
  while (releases.length) releases.shift()!()
  await vi.waitFor(() => expect(releases).toHaveLength(2))
  while (releases.length) releases.shift()!()
  await run
  expect(tracking.peak()).toBe(10)
})

it('keeps results in plan order even when writes finish out of order', async () => {
  const f = await fixture(4, 4)
  const gate = (path: string) => delay(path === '/a0' ? 60 : 5)
  trackOverlap(f.target, gate)
  const results = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(
    results.map((result) =>
      result.item.selection.kind === SelectionKind.File
        ? result.item.selection.file.path
        : 'object'
    )
  ).toEqual(['/a0', '/a1', '/a2', '/a3'])
})

it('stops admitting work after an uncertain write and drains what is in flight', async () => {
  const f = await fixture(4, 2)
  const seen: string[] = []
  Object.assign(f.target, {
    writeFile: vi.fn(async (path: string) => {
      seen.push(path)
      if (path === '/a0') throw new Error('reply lost after write')
      await delay(20)
      return { success: true as const, path, objectId: `object:${path}` }
    })
  })
  const results = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(seen).toEqual(['/a0', '/a1'])
  expect(f.engine.getSnapshot()!.status).toBe('needs-reconciliation')
  // Only settled items are reported; the rest stay pending for resume.
  expect(results.map((result) => result.item.state)).toEqual([
    'failed',
    'completed'
  ])
  expect(f.engine.getSnapshot()!.progress.pendingCount).toBe(2)
  const saved = await readStoredCheckpoint(f.storage, f.plan.id)
  expect(saved?.status).toBe('needs-reconciliation')
  expect(saved?.plan.items[0]?.outcome).toEqual({ kind: OUTCOME.unknown })
})

it('lets the files already copying finish before it reports a pause', async () => {
  const f = await fixture(5, 3)
  const releases: (() => void)[] = []
  const tracking = trackOverlap(
    f.target,
    () => new Promise<void>((resolve) => releases.push(resolve))
  )
  const run = f.engine.executeBytes(f.plan, f.source, f.target)
  await vi.waitFor(() => expect(releases).toHaveLength(3))
  f.engine.pause()
  // The pause waits for the three writes already started, so the status stays "running".
  expect(f.engine.getSnapshot()?.status).toBe('running')
  expect(releases).toHaveLength(3)
  while (releases.length) releases.shift()!()
  await vi.waitFor(() =>
    expect(f.engine.getSnapshot()?.status === ExecutionStatus.Paused).toBe(true)
  )
  expect(tracking.writeFile).toHaveBeenCalledTimes(3)
  expect(f.engine.getSnapshot()!.progress).toMatchObject({
    completedCount: 3,
    pendingCount: 2
  })
  f.engine.continue()
  await vi.waitFor(() => expect(releases).toHaveLength(2))
  while (releases.length) releases.shift()!()
  const results = await run
  expect(results.every((result) => result.success)).toBe(true)
  expect(tracking.writeFile).toHaveBeenCalledTimes(5)
})

it('overlaps reviewed replacements on distinct paths, which a plan cannot duplicate', async () => {
  const f = await fixture(2, 3)
  const reviewed = await f.engine.setCollisionOverwrites(
    f.plan,
    Object.assign(f.target, {
      inspectExisting: vi.fn(async (paths: readonly string[]) =>
        paths.map((path) => ({ path, id: `current:${path}`, size: 4 }))
      ),
      overwrite: {
        observeCurrent: vi.fn(async (path: string) => ({
          id: `current:${path}`
        })),
        uploadThenRemoveCurrent: vi.fn()
      }
    }),
    [
      { path: '/a0', observedId: 'current:/a0' },
      { path: '/a1', observedId: 'current:/a1' }
    ]
  )
  const releases: (() => void)[] = []
  let active = 0
  let peak = 0
  const overwrite =
    reviewed.items[0]?.selection.kind === SelectionKind.File
      ? reviewed.items[0].selection.conflict
      : undefined
  expect(overwrite?.action).toBe('overwrite-current')
  Object.assign(f.target, {
    overwrite: {
      observeCurrent: vi.fn(async (path: string) => ({
        id: `current:${path}`
      })),
      uploadThenRemoveCurrent: vi.fn(async (path: string) => {
        active++
        peak = Math.max(peak, active)
        await new Promise<void>((resolve) => releases.push(resolve))
        active--
        return { success: true as const, path, objectId: `object:${path}` }
      })
    }
  })
  const run = f.engine.executeBytes(reviewed, f.source, f.target)
  await vi.waitFor(() => expect(releases).toHaveLength(2))
  expect(releases).toHaveLength(2)
  releases.shift()!()
  releases.shift()!()
  await run
  expect(peak).toBe(2)
})

it('persists each item attempt before its payload is read, even while another item runs', async () => {
  const f = await fixture(2, 2)
  const observed: { path: string; state?: string; attemptId?: string }[] = []
  Object.assign(f.target, {
    writeFile: vi.fn(async (path: string) => {
      const saved = await readStoredCheckpoint(f.storage, f.plan.id)
      const item = saved?.plan.items.find(
        (candidate) =>
          candidate.selection.kind === SelectionKind.File &&
          candidate.selection.file.path === path
      )
      observed.push({
        path,
        ...(item?.state === undefined ? {} : { state: item.state }),
        ...(item?.attemptId === undefined ? {} : { attemptId: item.attemptId })
      })
      return { success: true as const, path, objectId: `object:${path}` }
    })
  })
  await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(observed).toHaveLength(2)
  for (const entry of observed) {
    expect(entry.state).toBe('in_progress')
    expect(entry.attemptId).toEqual(expect.any(String))
  }
})

it('admits no new item after an interrupt during pooled work', async () => {
  const f = await fixture(4, 2)
  const entered: string[] = []
  const releases: (() => void)[] = []
  Object.assign(f.target, {
    writeFile: vi.fn(async (path: string) => {
      entered.push(path)
      await new Promise<void>((resolve) => releases.push(resolve))
      return { success: true as const, path, objectId: `object:${path}` }
    })
  })
  const run = f.engine.executeBytes(f.plan, f.source, f.target)
  await vi.waitFor(() => expect(entered).toHaveLength(2))
  f.engine.interrupt()
  while (releases.length) releases.shift()!()
  await run
  expect(entered).toEqual(['/a0', '/a1'])
  expect(f.engine.getSnapshot()!.status).toBe('interrupted')
})
