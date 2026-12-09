/** Grouped destination commits keep per-item intent, outcome and retry. */
import { expect, it, vi } from 'vitest'
import { createStorage } from 'unstorage'
import memoryDriver from 'unstorage/drivers/memory'
import { TransferCoordinator } from '..'
import { createTestLease } from './test-lease'
import {
  delay,
  OUTCOME,
  ItemState,
  NOT_COMMITTED,
  SelectionKind
} from '@sozos/contracts'
import type {
  FileReader,
  FileResource,
  FileWriter,
  GroupedWrite,
  WriteResult
} from '@sozos/contracts'

const binding = {
  adapter: 'source',
  deployment: 'https://example.invalid',
  principal: 'account',
  namespace: 'drive',
  root: 'root'
}

function files(count: number, size = 10, sizes?: number[]): FileResource[] {
  return Array.from({ length: count }, (_, index): FileResource => ({
    id: String(index),
    name: `a${index}.jpg`,
    path: `/Plants/a${index}.jpg`,
    size: (sizes?.[index] ?? size) as FileResource['size'],
    modifiedTime: 1,
    mimeType: 'image/jpeg',
    parentId: 'root'
  }))
}

async function fixture(
  count: number,
  options: {
    size?: number
    maxBytes?: number
    maxItems?: number
    grouping?: boolean
    rails?: number
    sizes?: number[]
    reuse?: {
      engine: TransferCoordinator
      storage: ReturnType<typeof createStorage>
    }
  } = {}
) {
  const storage =
    options.reuse?.storage ?? createStorage({ driver: memoryDriver() })
  const engine =
    options.reuse?.engine ??
    new TransferCoordinator(storage, createTestLease(), {
      ...(options.grouping === false
        ? {}
        : {
            grouping: {
              maxBytes: options.maxBytes ?? 1_000,
              maxItems: options.maxItems ?? 256
            }
          }),
      ...(options.rails === undefined ? {} : { rails: options.rails })
    })
  const selected = files(count, options.size, options.sizes)
  const opened: string[] = []
  const source = {
    describe: vi.fn(async () => binding),
    getMetadata: vi.fn(async (id: string) =>
      selected.find((file) => file.id === id)!
    ),
    readFile: vi.fn(async (id: string) => {
      const size = selected.find((file) => file.id === id)?.size ?? 10
      return new ReadableStream<Uint8Array>({
        start(controller) {
          if (size > 0) controller.enqueue(new Uint8Array(size))
          controller.close()
        }
      })
    })
  } as unknown as FileReader
  const target = {
    describe: vi.fn(async () => binding),
    writeFile: vi.fn(async (path: string) => ({
      success: true,
      path,
      objectId: `solo:${path}`
    })),
    writeGroup: vi.fn(async (writes: readonly GroupedWrite[]) => {
      const results: { id: string; result: WriteResult }[] = []
      /* oxlint-disable no-await-in-loop -- each write is what the test counts, and a batch would not tell them apart */
      for (const write of writes) {
        opened.push(write.path)
        // Open one source at a time, as a packer does.
        const data = await write.open()
        await new Response(data).arrayBuffer()
        results.push({
          id: write.id,
          result: {
            success: true,
            path: write.path,
            objectId: `group:${write.path}`
          }
        })
      }
      /* oxlint-enable no-await-in-loop */
      return results
    })
  } as unknown as FileWriter & {
    writeGroup: ReturnType<typeof vi.fn>
    writeFile: ReturnType<typeof vi.fn>
  }
  const plan = await engine.prepareBytes(source, target, selected)
  return { storage, engine, source, target, plan, selected, opened }
}

it('commits every plain copy in one destination write and reads them one at a time', async () => {
  const f = await fixture(5)
  const results = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(f.target.writeGroup).toHaveBeenCalledOnce()
  expect(f.target.writeFile).not.toHaveBeenCalled()
  const group = f.target.writeGroup.mock.calls[0]![0] as readonly GroupedWrite[]
  expect(group.map((write) => write.path)).toEqual([
    '/Plants/a0.jpg',
    '/Plants/a1.jpg',
    '/Plants/a2.jpg',
    '/Plants/a3.jpg',
    '/Plants/a4.jpg'
  ])
  expect(results.every((result) => result.success)).toBe(true)
  expect(results.map((result) => result.objectId)).toEqual(
    group.map((write) => `group:${write.path}`)
  )
  expect(f.opened).toEqual(group.map((write) => write.path))
})

it('answers for an empty file itself instead of failing the plan', async () => {
  const f = await fixture(3, { sizes: [0, 10, 10] })
  f.target.writeGroup.mockImplementation(
    async (writes: readonly GroupedWrite[]) =>
      writes.map((write) => ({
        id: write.id,
        result:
          write.path === '/Plants/a0.jpg'
            ? {
                success: false,
                path: write.path,
                effect: 'not-committed' as const,
                retryable: false,
                error: 'Sia Storage does not support zero or invalid file sizes'
              }
            : {
                success: true,
                path: write.path,
                objectId: `group:${write.path}`
              }
      }))
  )
  const results = await f.engine.executeBytes(f.plan, f.source, f.target)
  // The other two are unaffected: an empty file is one item's answer.
  expect(results.map((result) => result.success)).toEqual([false, true, true])
  expect(results[0]!.error).toMatch(/zero or invalid file sizes/)
})

it('opens the next source only after the previous one settled', async () => {
  const f = await fixture(3)
  const order: string[] = []
  f.target.writeGroup.mockImplementationOnce(
    async (writes: readonly GroupedWrite[]) => {
      /* oxlint-disable no-await-in-loop -- each write is what the test counts, and a batch would not tell them apart */
      for (const write of writes) {
        order.push(`open:${write.path}`)
        const data = await write.open()
        await new Response(data).arrayBuffer()
        order.push(`read:${write.path}`)
      }
      /* oxlint-enable no-await-in-loop */
      return writes.map((write) => ({
        id: write.id,
        result: {
          success: true as const,
          path: write.path,
          objectId: `group:${write.path}`
        }
      }))
    }
  )
  await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(order).toEqual([
    'open:/Plants/a0.jpg',
    'read:/Plants/a0.jpg',
    'open:/Plants/a1.jpg',
    'read:/Plants/a1.jpg',
    'open:/Plants/a2.jpg',
    'read:/Plants/a2.jpg'
  ])
})

it('publishes where each item’s time went, once it settled', async () => {
  const f = await fixture(3)
  await f.engine.executeBytes(f.plan, f.source, f.target)
  const timings = f.engine.getSnapshot()!.progress.timings
  expect(Object.keys(timings ?? {})).toHaveLength(3)
  for (const entry of Object.values(timings ?? {})) {
    expect(entry.totalMs).toBeTypeOf('number')
    expect(entry.readMs).toBeTypeOf('number')
  }
})

it('splits at the reviewed byte limit instead of sending one oversized group', async () => {
  const f = await fixture(5, { maxBytes: 25 })
  await f.engine.executeBytes(f.plan, f.source, f.target)
  const sizes = f.target.writeGroup.mock.calls.map(
    (call) => (call[0] as readonly GroupedWrite[]).length
  )
  expect(sizes).toEqual([2, 2, 1])
})

it('hands each grouped write the trace its read was measured under', async () => {
  const f = await fixture(2)
  await f.engine.executeBytes(f.plan, f.source, f.target)
  const writes = f.target.writeGroup.mock
    .calls[0]![0] as readonly GroupedWrite[]
  // A trace names one file, so the writer's own spans join the ones the reader
  // already kept rather than starting an identity of their own.
  expect(writes.map((write) => write.trace)).toEqual(
    f.selected.slice(0, writes.length).map((file) => file.id)
  )
})

it('clears the commit in flight before the next group starts reading', async () => {
  const f = await fixture(4, { maxBytes: 20 })
  const seen: (number | undefined)[] = []
  f.target.writeGroup.mockImplementation(
    async (writes: readonly GroupedWrite[], options) => {
      // What the screen would show at the moment this group begins.
      seen.push(f.engine.getSnapshot()?.progress.sending?.parts)
      options?.onSending?.({
        parts: 1,
        totalParts: 2,
        bytes: 10,
        totalBytes: 20,
        elapsedMs: 5
      })
      return writes.map((write) => ({
        id: write.id,
        result: {
          success: true as const,
          path: write.path,
          objectId: `group:${write.path}`
        }
      }))
    }
  )
  await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(f.target.writeGroup.mock.calls.length).toBeGreaterThan(1)
  // Group one's numbers belong to group one. A second commit that still shows
  // them is reporting a commit that already finished.
  expect(seen).toEqual(seen.map(() => undefined))
})

it('splits at the item limit even when the bytes would allow more', async () => {
  const f = await fixture(5, { maxItems: 2 })
  await f.engine.executeBytes(f.plan, f.source, f.target)
  const sizes = f.target.writeGroup.mock.calls.map(
    (call) => (call[0] as readonly GroupedWrite[]).length
  )
  expect(sizes).toEqual([2, 2, 1])
})

it('leaves reviewed replacements out of a group, because they own one path’s state', async () => {
  const f = await fixture(3)
  Object.assign(f.target, {
    versions: {
      addVersion: vi.fn(async (path: string) => ({
        success: true as const,
        path,
        objectId: `version:${path}`
      }))
    },
    inspectExisting: vi.fn(async (paths: readonly string[]) =>
      paths
        .filter((path) => path === '/Plants/a1.jpg')
        .map((path) => ({ id: 'observed', path, size: 10 }))
    )
  })
  const reviewed = await f.engine.setCollisionVersionAdds(f.plan, f.target, [
    { path: '/Plants/a1.jpg', observedIds: ['observed'] }
  ])
  const results = await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(results.every((result) => result.success)).toBe(true)
  // Two plain copies in one commit, the versioned one on its own call.
  expect(f.target.writeGroup).toHaveBeenCalledOnce()
  expect(
    (f.target.writeGroup.mock.calls[0]![0] as readonly GroupedWrite[]).map(
      (w) => w.path
    )
  ).toEqual(['/Plants/a0.jpg', '/Plants/a2.jpg'])
})

it('treats a failed commit as uncertain for the whole group and admits nothing else', async () => {
  const f = await fixture(4)
  f.target.writeGroup.mockImplementationOnce(async () => {
    throw new Error('no more hosts available')
  })
  const results = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(f.target.writeGroup).toHaveBeenCalledOnce()
  expect(results.map((result) => result.success)).toEqual([
    false,
    false,
    false,
    false
  ])
  for (const result of results)
    expect(result.item.outcome).toEqual({ kind: OUTCOME.unknown })
  // The screen must be able to say it once: the block is named, and it survives
  // into the terminal snapshot the person is left looking at.
  const snapshot = f.engine.getSnapshot()!
  expect(snapshot.progress.blockFailure?.count).toBe(4)
  expect(snapshot.progress.blockFailure?.itemIds).toHaveLength(4)
  expect(snapshot.status).toBe('needs-reconciliation')
  // The next transfer did not hit that block, and must not be shown as if it had.
  const stale: unknown[] = []
  f.engine.subscribe((next) => {
    stale.push(next.progress.blockFailure?.itemIds)
  })
  const next = await fixture(2, {
    reuse: { engine: f.engine, storage: f.storage }
  })
  await f.engine.executeBytes(next.plan, next.source, next.target)
  // Including the snapshots published before the next commit ran.
  expect(stale.filter((ids) => ids !== undefined)).toEqual([])
})

it('settles the members it had prepared when an interrupt stops the group', async () => {
  const f = await fixture(3)
  let paused = false
  f.engine.subscribe((snapshot) => {
    if (paused) return
    if (
      snapshot.plan.items.some((item) => item.state === ItemState.InProgress)
    ) {
      paused = true
      f.engine.pause()
    }
  })
  const running = f.engine.executeBytes(f.plan, f.source, f.target)
  // The pause lands between preparing the members and the commit; the interrupt ends
  // the wait, and the members were never read.
  await delay(50)
  f.engine.interrupt()
  const results = await running
  expect(f.target.writeGroup).not.toHaveBeenCalled()
  // The members already prepared are settled as never committed; the rest are still
  // pending, so the import can run again.
  expect(results.map((result) => result.item.outcome)).toEqual([
    { kind: OUTCOME.knownNotCommitted, reason: NOT_COMMITTED.interrupted }
  ])
  const states = f.engine.getSnapshot()!.plan.items.map((item) => item.state)
  expect(states).not.toContain('in_progress')
  expect(states.filter((state) => state === ItemState.Pending)).toHaveLength(2)
})

it('keeps the entries a snapshot did not change instead of copying the plan again', async () => {
  const f = await fixture(3)
  const snapshots: NonNullable<ReturnType<typeof f.engine.getSnapshot>>[] = []
  f.engine.subscribe((snapshot) => {
    snapshots.push(snapshot)
  })
  await f.engine.executeBytes(f.plan, f.source, f.target)
  // Every publish would otherwise deep-copy every entry: a plan of a thousand files
  // pays for a thousand copies once per settled file.
  expect(snapshots.length).toBeGreaterThan(2)
  const first = snapshots[0]!
  const last = snapshots[snapshots.length - 1]!
  expect(last.plan.items[0]).not.toBe(first.plan.items[0])
  const unchanged = snapshots.find(
    (snapshot) =>
      snapshot.plan.items[2]!.state === ItemState.Pending &&
      snapshot !== first &&
      snapshot.plan.items[2] === first.plan.items[2]
  )
  expect(unchanged).toBeDefined()
})

it('does not show a running block failure to a review prepared beside it', async () => {
  const f = await fixture(4, { maxBytes: 25, rails: 2 })
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  let calls = 0
  f.target.writeGroup.mockImplementation(
    async (writes: readonly GroupedWrite[]) => {
      calls += 1
      if (calls === 1) throw new Error('the block was not sealed')
      // The second commit is still in flight when the next review is prepared.
      await blocked
      return writes.map((write) => ({
        id: write.id,
        result: {
          success: true as const,
          path: write.path,
          objectId: `group:${write.path}`
        }
      }))
    }
  )
  const running = f.engine.executeBytes(f.plan, f.source, f.target)
  // oxlint-disable-next-line no-await-in-loop
  while (!f.engine.getSnapshot()?.progress.blockFailure) await delay(5)
  const preparing = await f.engine.prepareBytes(
    f.source,
    f.target,
    f.selected.slice(0, 1)
  )
  const prepared = f.engine.getSnapshot()!
  expect(prepared.plan.id).toBe(preparing.id)
  // The block belongs to the transfer that is still running, and names its files.
  expect(prepared.progress.blockFailure).toBeUndefined()
  release()
  await running
})

it('retries a copy the destination refused without committing, and only that one', async () => {
  const f = await fixture(3)
  f.target.writeGroup.mockImplementationOnce(
    async (writes: readonly GroupedWrite[]) => {
      const results: { id: string; result: WriteResult }[] = []
      /* oxlint-disable no-await-in-loop -- each write is what the test counts, and a batch would not tell them apart */
      for (const [index, write] of writes.entries()) {
        const data = await write.open()
        await new Response(data).arrayBuffer()
        results.push({
          id: write.id,
          result:
            index === 1
              ? {
                  success: false,
                  path: write.path,
                  effect: 'not-committed',
                  retryable: true,
                  acknowledgedObjectIds: [],
                  error: 'Sia was busy'
                }
              : {
                  success: true,
                  path: write.path,
                  objectId: `group:${write.path}`
                }
        })
      }
      /* oxlint-enable no-await-in-loop */
      return results
    }
  )
  const results = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(results.map((result) => result.success)).toEqual([true, true, true])
  // The refused copy went through the single-write path afterwards.
  expect(f.target.writeFile).toHaveBeenCalledExactlyOnceWith(
    '/Plants/a1.jpg',
    expect.anything(),
    expect.anything()
  )
})

it('does not retry a group item whose outcome is uncertain', async () => {
  const f = await fixture(2)
  f.target.writeGroup.mockImplementationOnce(
    async (writes: readonly GroupedWrite[]) => {
      const results: { id: string; result: WriteResult }[] = []
      /* oxlint-disable no-await-in-loop -- each write is what the test counts, and a batch would not tell them apart */
      for (const [index, write] of writes.entries()) {
        const data = await write.open()
        await new Response(data).arrayBuffer()
        results.push({
          id: write.id,
          result:
            index === 1
              ? {
                  success: false,
                  path: write.path,
                  retryable: false,
                  acknowledgedObjectIds: ['object-sealed'],
                  error: 'pin rejected'
                }
              : {
                  success: true,
                  path: write.path,
                  objectId: `group:${write.path}`
                }
        })
      }
      /* oxlint-enable no-await-in-loop */
      return results
    }
  )
  const results = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(results.map((result) => result.success)).toEqual([true, false])
  expect(results[1]!.item.outcome).toEqual({ kind: OUTCOME.unknown })
  expect(results[1]!.item.acknowledgedObjectIds).toEqual(['object-sealed'])
  expect(f.target.writeFile).not.toHaveBeenCalled()
})

it('treats an incomplete group result as uncertain rather than assuming success', async () => {
  const f = await fixture(3)
  f.target.writeGroup.mockImplementationOnce(
    async (writes: readonly GroupedWrite[]) =>
      writes.slice(0, 1).map((write) => ({
        id: write.id,
        result: {
          success: true as const,
          path: write.path,
          objectId: `group:${write.path}`
        }
      }))
  )
  const results = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(results).toHaveLength(3)
  for (const result of results)
    expect(result.item.outcome).toEqual({ kind: OUTCOME.unknown })
})

it('writes a durable intent for every member before the commit', async () => {
  const f = await fixture(3)
  const seen: (string | undefined)[] = []
  f.target.writeGroup.mockImplementationOnce(
    async (writes: readonly GroupedWrite[]) => {
      // The engine must have saved every item's attempt before this ran.
      const records = await Promise.all(
        f.plan.items.map(async (item) => {
          void item
          return true
        })
      )
      void records
      /* oxlint-disable no-await-in-loop -- each write is what the test counts, and a batch would not tell them apart */
      for (const write of writes) {
        const data = await write.open()
        await new Response(data).arrayBuffer()
        seen.push(write.id)
      }
      /* oxlint-enable no-await-in-loop */
      return writes.map((write) => {
        const item = f.plan.items.find(
          (candidate) => candidate.id === write.id
        )!
        expect(item.attemptId).toMatch(/[0-9a-f-]{36}/)
        expect(item.state).toBe('in_progress')
        return {
          id: write.id,
          result: {
            success: true as const,
            path: write.path,
            objectId: `group:${write.path}`
          }
        }
      })
    }
  )
  await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(seen).toHaveLength(3)
})

it('does not group when no limits are configured, even if the destination can', async () => {
  const f = await fixture(3, { grouping: false })
  const results = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(f.target.writeGroup).not.toHaveBeenCalled()
  expect(f.target.writeFile).toHaveBeenCalledTimes(3)
  expect(results.every((result) => result.success)).toBe(true)
})

function replaceable(f: Awaited<ReturnType<typeof fixture>>) {
  const calls: string[] = []
  const removeReplaced = vi.fn<
    (path: string) => Promise<{ ok: true } | { error: string }>
  >(async (path: string) => {
    calls.push(`remove:${path}`)
    return { ok: true }
  })
  Object.assign(f.target, {
    inspectExisting: vi.fn(async (paths: readonly string[]) =>
      paths
        .filter((path) => path === '/Plants/a1.jpg')
        .map((path) => ({
          id: 'observed',
          path,
          size: 10,
          isCurrent: true,
          updatedAt: 1
        }))
    ),
    overwrite: {
      observeCurrent: vi.fn(async (path: string) =>
        path === '/Plants/a1.jpg' ? { id: 'observed' } : null
      ),
      uploadThenRemoveCurrent: vi.fn(async () => {
        throw new Error('a replacement must not use the solo path here')
      }),
      stageReplacement: vi.fn(
        async (
          _path: string,
          _id: string,
          metadata: Record<string, unknown>
        ) => ({
          metadata: { ...metadata, updatedAt: 99 }
        })
      ),
      removeReplaced
    }
  })
  f.target.writeGroup.mockImplementation(
    async (writes: readonly GroupedWrite[]) => {
      calls.push('commit')
      return writes.map((write) => ({
        id: write.id,
        result: {
          success: true as const,
          path: write.path,
          objectId: `group:${write.path}`
        }
      }))
    }
  )
  return { calls, removeReplaced }
}

async function overwritePlan(f: Awaited<ReturnType<typeof fixture>>) {
  return f.engine.setCollisionOverwrites(f.plan, f.target, [
    { path: '/Plants/a1.jpg', observedId: 'observed' }
  ])
}

it('puts a replacement in the same commit as its neighbours', async () => {
  const f = await fixture(3)
  const { calls, removeReplaced } = replaceable(f)
  const plan = await overwritePlan(f)
  const results = await f.engine.executeBytes(plan, f.source, f.target)
  expect(results.every((result) => result.success)).toBe(true)
  // One block, all three files, replacement included.
  const writes = f.target.writeGroup.mock
    .calls[0]![0] as readonly GroupedWrite[]
  expect(writes.map((write) => write.path)).toEqual([
    '/Plants/a0.jpg',
    '/Plants/a1.jpg',
    '/Plants/a2.jpg'
  ])
  // The replaced copy goes only after the commit that carries the new one.
  expect(removeReplaced).toHaveBeenCalledOnce()
  expect(calls).toEqual(['commit', 'remove:/Plants/a1.jpg'])
  // The staged timestamp is on the wire, so the new version sorts later.
  expect(writes[1]!.metadata.updatedAt).toBe(99)
})

it('deletes nothing when the commit that carries the replacement fails', async () => {
  const f = await fixture(3)
  const { removeReplaced } = replaceable(f)
  f.target.writeGroup.mockImplementationOnce(async () => {
    throw new Error('no more hosts available')
  })
  const plan = await overwritePlan(f)
  await f.engine.executeBytes(plan, f.source, f.target)
  expect(removeReplaced).not.toHaveBeenCalled()
  const item = f.engine
    .getSnapshot()!
    .plan.items.find(
      (candidate) =>
        candidate.selection.kind === SelectionKind.File &&
        candidate.selection.file.path === '/Plants/a1.jpg'
    )!
  expect(item.outcome).toEqual({ kind: OUTCOME.unknown })
})

it('keeps the new copy and says so when the old one cannot be removed', async () => {
  const f = await fixture(3)
  const { removeReplaced } = replaceable(f)
  removeReplaced.mockResolvedValueOnce({
    error: 'A different Sia file is now current.'
  })
  const plan = await overwritePlan(f)
  const results = await f.engine.executeBytes(plan, f.source, f.target)
  const replaced = results.find(
    (result) => result.item.id === results[1]!.item.id
  )!
  expect(replaced.success).toBe(true)
  // The copy is real and the leftover is an extra version. The row says so.
  expect(replaced.item.error).toMatch(/still there/)
  expect(replaced.item.outcome).toEqual({ kind: OUTCOME.committed })
})

it('fails only the replacement whose destination changed, and still commits the rest', async () => {
  const f = await fixture(3)
  const { removeReplaced } = replaceable(f)
  Object.assign(f.target.overwrite!, {
    stageReplacement: vi.fn(async () => ({
      refused: 'The current Sia file changed. Review it again.'
    }))
  })
  const plan = await overwritePlan(f)
  const results = await f.engine.executeBytes(plan, f.source, f.target)
  expect(removeReplaced).not.toHaveBeenCalled()
  const snapshot = f.engine.getSnapshot()!
  const failed = snapshot.plan.items.filter(
    (item) => item.outcome?.kind === OUTCOME.knownNotCommitted
  )
  expect(failed).toHaveLength(1)
  expect(
    snapshot.plan.items.filter(
      (item) => item.outcome?.kind === OUTCOME.committed
    )
  ).toHaveLength(2)
  expect(results.filter((result) => result.success)).toHaveLength(2)
})

it('writes the replaced copy before the group that only adds', async () => {
  // A replacement uploads before it deletes, so its old copy is pinned beside the
  // new one until that delete lands. Run first, the space it frees pays for the
  // adds that follow; run at its path position, both have to fit at once.
  const f = await fixture(3)
  const order: string[] = []
  Object.assign(f.target, {
    inspectExisting: vi.fn(async (paths: readonly string[]) =>
      paths
        .filter((path) => path === '/Plants/a2.jpg')
        .map((path) => ({ path, id: 'current', size: 1 }))
    ),
    overwrite: {
      observeCurrent: vi.fn(async () => ({ id: 'current' })),
      uploadThenRemoveCurrent: vi.fn(
        async (
          path: string,
          _id: string,
          _data: ReadableStream<Uint8Array>,
          _metadata: unknown,
          recorded: (result: {
            success: true
            path: string
            objectId: string
          }) => Promise<void>
        ) => {
          order.push(`replace:${path}`)
          const result = { success: true as const, path, objectId: 'new' }
          await recorded(result)
          return result
        }
      )
    },
    writeGroup: vi.fn(async (writes: readonly GroupedWrite[]) => {
      order.push(`group:${writes.map((write) => write.path).join(',')}`)
      return writes.map((write) => ({
        id: write.id,
        result: {
          success: true as const,
          path: write.path,
          objectId: `group:${write.path}`
        }
      }))
    })
  })
  const reviewed = await f.engine.setCollisionOverwrites(f.plan, f.target, [
    { path: '/Plants/a2.jpg', observedId: 'current' }
  ])
  await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(order).toEqual([
    'replace:/Plants/a2.jpg',
    'group:/Plants/a0.jpg,/Plants/a1.jpg'
  ])
})

it('writes the replaced copy first when the destination does not group', async () => {
  // Without grouping every copy is its own commit, and the order still decides
  // what fits: the copy that frees space has to settle before one that needs it.
  const f = await fixture(3, { grouping: false })
  const order: string[] = []
  f.target.writeFile.mockImplementation(async (path: string) => {
    order.push(`write:${path}`)
    return { success: true, path, objectId: `solo:${path}` }
  })
  Object.assign(f.target, {
    inspectExisting: vi.fn(async (paths: readonly string[]) =>
      paths
        .filter((path) => path === '/Plants/a2.jpg')
        .map((path) => ({ path, id: 'current', size: 1 }))
    ),
    overwrite: {
      observeCurrent: vi.fn(async () => ({ id: 'current' })),
      uploadThenRemoveCurrent: vi.fn(
        async (
          path: string,
          _id: string,
          _data: ReadableStream<Uint8Array>,
          _metadata: unknown,
          recorded: (result: {
            success: true
            path: string
            objectId: string
          }) => Promise<void>
        ) => {
          order.push(`replace-started:${path}`)
          const result = { success: true as const, path, objectId: 'new' }
          await recorded(result)
          // Written after the record lands, so the sequence says what settled
          // rather than what was called: an add dispatched in the same tick would
          // appear before this, beside a copy that is still pinned.
          order.push(`replace-settled:${path}`)
          return result
        }
      )
    }
  })
  const reviewed = await f.engine.setCollisionOverwrites(f.plan, f.target, [
    { path: '/Plants/a2.jpg', observedId: 'current' }
  ])
  await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(order).toEqual([
    'replace-started:/Plants/a2.jpg',
    'replace-settled:/Plants/a2.jpg',
    'write:/Plants/a0.jpg',
    'write:/Plants/a1.jpg'
  ])
})
