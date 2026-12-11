import { afterEach, expect, it } from 'vitest'
import {
  ExecutionStatus,
  ItemState,
  SelectionKind,
  type TransferPlan,
  OUTCOME
} from '@sozos/contracts'
import type { Storage, StorageValue } from 'unstorage'
import { plan } from './fixtures'
import { createTransferStorage } from '../storage'
import {
  headerKey,
  itemPrefix,
  planKey,
  readStoredCheckpoint,
  removeStoredCheckpoint,
  storedPlan,
  writeStoredCheckpoint
} from '../stored-checkpoint'

const stores: Storage[] = []
afterEach(async () => {
  await Promise.all(stores.splice(0).map((s) => s.dispose()))
})

async function storage() {
  const created = await createTransferStorage('test')
  stores.push(created)
  return created
}

/** The order a storage saw writes in, so the commit point can be asserted. */
function recording(target: Storage) {
  const writes: string[] = []
  const seen = new Proxy(target, {
    get(object, key, receiver) {
      if (key === 'setItem')
        return async (itemKey: string, value: unknown) => {
          writes.push(itemKey)
          return object.setItem(itemKey, value as StorageValue)
        }
      return Reflect.get(object, key, receiver)
    }
  })
  return { writes, storage: seen }
}

it('stores one plan record, one record per changed item, and a header', async () => {
  const target = await storage()
  const reviewed = plan()
  const { writes, storage: recorder } = recording(target)
  await writeStoredCheckpoint(recorder, {
    status: ExecutionStatus.Running,
    plan: reviewed,
    writePlan: true,
    dirty: [0],
    savedAt: 7
  })
  // Plan and item land before the header: the header is the commit point, so it
  // may lag its items but never lead them.
  expect(writes.map((key) => key.replace('transfer', 'T'))).toEqual([
    'T-plan:job',
    'T-item:job:00000000',
    'T:job'
  ])
  expect(await target.getKeys()).toEqual(
    expect.arrayContaining([
      headerKey('job'),
      planKey('job'),
      `${itemPrefix('job')}00000000`
    ])
  )
})

it('composes the records back into the checkpoint the caller reads', async () => {
  const target = await storage()
  const reviewed = plan()
  await writeStoredCheckpoint(target, {
    status: ExecutionStatus.Running,
    plan: reviewed,
    writePlan: true,
    dirty: [0],
    savedAt: 7
  })
  const loaded = await readStoredCheckpoint(target, 'job')
  expect(loaded?.status).toBe('running')
  expect(loaded?.savedAt).toBe(7)
  expect(loaded?.plan.items[0]?.state).toBe(ItemState.Pending)
  expect(loaded?.progress.pendingCount).toBe(1)
})

it('writes only what a run changed, and leaves the reviewed plan alone', async () => {
  const target = await storage()
  const reviewed = plan()
  await writeStoredCheckpoint(target, {
    status: ExecutionStatus.Running,
    plan: reviewed,
    writePlan: true,
    dirty: [0]
  })
  const afterFirst = structuredClone(await target.getItem(planKey('job')))

  reviewed.items[0]!.state = ItemState.Completed
  reviewed.items[0]!.outcome = { kind: OUTCOME.committed }
  reviewed.items[0]!.objectId = 'object'
  await writeStoredCheckpoint(target, {
    status: ExecutionStatus.Completed,
    plan: reviewed,
    dirty: [0]
  })

  expect(await target.getItem(planKey('job'))).toEqual(afterFirst)
  const loaded = await readStoredCheckpoint(target, 'job')
  expect(loaded?.plan.items[0]).toMatchObject({
    state: ItemState.Completed,
    objectId: 'object',
    outcome: { kind: OUTCOME.committed }
  })
  expect(loaded?.progress.completedCount).toBe(1)
  expect(loaded?.progress.bytesTransferred).toBe(5)
})

it('treats a missing item record as not started rather than as a lost outcome', async () => {
  const target = await storage()
  const reviewed = plan()
  await writeStoredCheckpoint(target, {
    status: ExecutionStatus.Ready,
    plan: reviewed,
    writePlan: true
  })
  const loaded = await readStoredCheckpoint(target, 'job')
  expect(loaded?.plan.items[0]?.state).toBe(ItemState.Pending)
  expect(loaded?.plan.items[0]?.outcome).toBeUndefined()
})

it('reads an entry written after the caller listed the store', async () => {
  const target = await storage()
  const reviewed = plan()
  await writeStoredCheckpoint(target, {
    status: ExecutionStatus.Running,
    plan: reviewed,
    writePlan: true
  })
  const listed = await target.getKeys()
  // A run commits its entry after the caller listed the store, so a reader that
  // trusted the snapshot would compose the plan from an entry that no longer holds.
  const committed = {
    ...reviewed,
    items: [
      {
        ...reviewed.items[0]!,
        state: ItemState.Completed,
        outcome: { kind: OUTCOME.committed }
      }
    ]
  } as TransferPlan
  await writeStoredCheckpoint(target, {
    status: ExecutionStatus.Completed,
    plan: committed,
    dirty: [0]
  })
  const loaded = await readStoredCheckpoint(target, 'job', listed)
  expect(loaded?.plan.items[0]?.state).toBe(ItemState.Completed)
})

it('returns null only when nothing at all is stored for the job', async () => {
  const target = await storage()
  expect(await readStoredCheckpoint(target, 'job')).toBeNull()
})

it('refuses a record written by another build instead of guessing at it', async () => {
  const target = await storage()
  await target.setItem(headerKey('job'), {
    version: 1,
    jobId: 'job',
    status: ExecutionStatus.Running,
    savedAt: 1
  })
  await expect(readStoredCheckpoint(target, 'job')).rejects.toThrow(
    'different version'
  )
  // Refusing a record never edits it.
  expect(await target.getItem(headerKey('job'))).toMatchObject({ version: 1 })
})

it('refuses a whole record stored where a header belongs, instead of converting it', async () => {
  // An earlier layout kept the plan inside the header. Reading it as a header
  // would mean inventing the layout this build writes; refusing costs a re-review.
  const target = await storage()
  await target.setItem(headerKey('job'), {
    version: 0,
    jobId: 'job',
    status: ExecutionStatus.Running,
    savedAt: 1,
    plan: plan()
  })
  await expect(readStoredCheckpoint(target, 'job')).rejects.toThrow('header')
})

it('refuses a header whose file list is missing instead of inventing work', async () => {
  const target = await storage()
  await target.setItem(headerKey('job'), {
    version: 0,
    jobId: 'job',
    status: ExecutionStatus.Running,
    savedAt: 1
  })
  await expect(readStoredCheckpoint(target, 'job')).rejects.toThrow(
    'missing its file list'
  )
})

it('refuses a stored status the items cannot support, without rewriting it', async () => {
  const target = await storage()
  const reviewed = plan()
  await writeStoredCheckpoint(target, {
    status: ExecutionStatus.Completed,
    plan: reviewed,
    writePlan: true,
    dirty: [0]
  })
  await expect(readStoredCheckpoint(target, 'job')).rejects.toThrow(
    'Invalid saved import'
  )
  expect(await target.getItem(headerKey('job'))).toMatchObject({
    status: ExecutionStatus.Completed
  })
})

it('refuses a corrupt item record rather than merging it into the plan', async () => {
  const target = await storage()
  const reviewed = plan()
  await writeStoredCheckpoint(target, {
    status: ExecutionStatus.Running,
    plan: reviewed,
    writePlan: true,
    dirty: [0]
  })
  await target.setItem(`${itemPrefix('job')}00000001`, {
    state: ItemState.InProgress
  })
  await expect(readStoredCheckpoint(target, 'job')).rejects.toThrow(
    'Invalid transfer item record'
  )
})

it('removes every record for one job and leaves other jobs alone', async () => {
  const target = await storage()
  const first = plan()
  const second = { ...plan(), id: 'other' }
  for (const reviewed of [first, second])
    // oxlint-disable-next-line no-await-in-loop
    await writeStoredCheckpoint(target, {
      status: ExecutionStatus.Running,
      plan: reviewed,
      writePlan: true,
      dirty: [0]
    })
  await removeStoredCheckpoint(target, first.id)
  expect(await target.getKeys()).toEqual(
    expect.arrayContaining([
      headerKey('other'),
      planKey('other'),
      `${itemPrefix('other')}00000000`
    ])
  )
  expect(
    (await target.getKeys()).some(
      (key) => key.includes('job') && !key.includes('other')
    )
  ).toBe(false)
  expect(await readStoredCheckpoint(target, 'other')).not.toBeNull()
})

it('strips the per-run marks from the reviewed plan it stores', () => {
  const reviewed = plan()
  const item = reviewed.items[0]!
  item.state = ItemState.Failed
  item.retryCount = 3
  item.error = 'boom'
  item.attemptId = 'attempt'
  item.objectId = 'object'
  const stored: TransferPlan = storedPlan(reviewed)
  expect(stored.items[0]).toEqual({
    id: 'item',
    state: ItemState.Pending,
    retryCount: 0,
    selection: item.selection
  })
})

it('refuses to write an item its own reader would reject', async () => {
  const target = await storage()
  const reviewed = plan()
  // The plan record is validated as a whole, so a later save is the one that can
  // reach an inconsistent item.
  await writeStoredCheckpoint(target, {
    status: ExecutionStatus.Running,
    plan: reviewed,
    writePlan: true
  })
  reviewed.items[0]!.state = ItemState.Failed
  reviewed.items[0]!.retryCount = 1
  await expect(
    writeStoredCheckpoint(target, {
      status: ExecutionStatus.Running,
      plan: reviewed,
      dirty: [0]
    })
  ).rejects.toThrow()
  // The refused save left the earlier header in place, and the record still loads.
  expect(await target.getItem(headerKey('job'))).toMatchObject({
    status: ExecutionStatus.Running
  })
  expect(await readStoredCheckpoint(target, 'job')).not.toBeNull()
})

it('removes the file list before the item records, so a failed removal fails loudly', async () => {
  const target = await storage()
  const reviewed = plan()
  reviewed.items[0]!.state = ItemState.Completed
  reviewed.items[0]!.outcome = { kind: OUTCOME.committed }
  reviewed.items[0]!.objectId = 'object'
  await writeStoredCheckpoint(target, {
    status: ExecutionStatus.Completed,
    plan: reviewed,
    writePlan: true,
    dirty: [0]
  })
  const refusesItems = new Proxy(target, {
    get(object, key, receiver) {
      if (key === 'removeItem')
        return async (itemKey: string) => {
          if (itemKey.startsWith(itemPrefix('job'))) throw new Error('quota')
          return object.removeItem(itemKey)
        }
      return Reflect.get(object, key, receiver)
    }
  })
  await expect(removeStoredCheckpoint(refusesItems, 'job')).rejects.toThrow(
    'quota'
  )
  // A half-removed record fails loudly instead of composing its remaining items
  // as unstarted work, and it can still be removed.
  expect(await target.getItem(planKey('job'))).toBeNull()
  expect(await target.getItem(headerKey('job'))).not.toBeNull()
  await expect(readStoredCheckpoint(target, 'job')).rejects.toThrow(
    'missing its file list'
  )
  await removeStoredCheckpoint(target, 'job')
  expect(await readStoredCheckpoint(target, 'job')).toBeNull()
})

it('reads the item records concurrently', async () => {
  const target = await storage()
  const reviewed = plan({
    itemCount: 8,
    totalSize: 40,
    items: Array.from({ length: 8 }, (_, index) => ({
      ...plan().items[0]!,
      id: `item-${index}`,
      selection: {
        kind: SelectionKind.File,
        file: {
          ...plan().items[0]!.selection.file,
          id: `file-${index}`,
          name: `file-${index}`,
          path: `/Folder/file-${index}`
        }
      }
    }))
  })
  await writeStoredCheckpoint(target, {
    status: ExecutionStatus.Running,
    plan: reviewed,
    writePlan: true,
    dirty: [0, 1, 2, 3, 4, 5, 6, 7]
  })
  let inFlight = 0
  let peak = 0
  const counting = new Proxy(target, {
    get(object, key, receiver) {
      if (key === 'getItem')
        return async (itemKey: string) => {
          if (itemKey.startsWith(itemPrefix('job'))) {
            inFlight += 1
            peak = Math.max(peak, inFlight)
            await Promise.resolve()
            inFlight -= 1
          }
          return object.getItem(itemKey)
        }
      return Reflect.get(object, key, receiver)
    }
  })
  await readStoredCheckpoint(counting, 'job')
  expect(peak).toBeGreaterThan(1)
})

it('refuses a truncated file list with a readable error', async () => {
  const target = await storage()
  await writeStoredCheckpoint(target, {
    status: ExecutionStatus.Running,
    plan: plan(),
    writePlan: true
  })
  await target.setItem(planKey('job'), { id: 'job' })
  await expect(readStoredCheckpoint(target, 'job')).rejects.toThrow(
    /Your saved data was not changed/
  )
})
