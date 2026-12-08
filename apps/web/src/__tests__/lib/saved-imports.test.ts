import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
import { afterEach, expect, it } from 'vitest'
import type { Storage } from 'unstorage'
import {
  confirmedCopyHistory,
  createTransferStorage,
  headerKey,
  readStoredCheckpoint,
  writeStoredCheckpoint
} from '@sozos/persist'
import {
  ExecutionStatus,
  ItemState,
  PlanMechanism,
  Placement,
  SelectionKind,
  type ByteSize,
  type ByteTransferPlan,
  type TransferCheckpoint
} from '@sozos/contracts'
import { browserJobLease } from '@sozos/transfer'
import { installTestLocks } from '@/__tests__/test-utils/locks'
import {
  cancelSavedImport,
  compactFinishedImports,
  forgetSavedImport,
  listSavedImports,
  removeSavedImport
} from '@/lib/saved-imports'
import { previewStorage } from '@/lib/thumbnail-jobs'

/** Records every line this module writes, so a test reads the report a person would. */
function recording() {
  const logs = createLogRecorder()
  configureSync({
    sinks: { logs: logs.sink },
    loggers: [
      { category: ['logtape', 'meta'], sinks: [] },
      { category: ['sozos', 'persist'], lowestLevel: 'debug', sinks: ['logs'] }
    ]
  })
  return logs
}

afterEach(() => {
  resetSync()
})

/**
 * Persist a fixture in the stored layout.
 *
 * The writer takes the plan, the status and the item indexes that changed, so a
 * fixture must say `dirty`. Otherwise only the header moves and the read-back
 * is composed from a plan the fixture never wrote.
 */
async function writeFixture(storage: Storage, record: TransferCheckpoint) {
  await writeStoredCheckpoint(storage, {
    plan: record.plan,
    status: record.status,
    savedAt: record.savedAt,
    writePlan: true,
    dirty: record.plan.items.map((_, index) => index)
  })
}

type ByteCheckpoint = TransferCheckpoint & { plan: ByteTransferPlan }

function checkpoint(id: string): ByteCheckpoint {
  const file = {
    id: 'file',
    name: 'file.pdf',
    path: '/file.pdf',
    parentId: 'root',
    size: 10 as ByteSize,
    modifiedTime: 1,
    mimeType: 'application/pdf'
  }
  const binding = {
    adapter: 'dropbox',
    deployment: 'https://fixture.invalid',
    principal: 'owner',
    namespace: 'home',
    root: 'root'
  }
  return {
    version: 0,
    jobId: id,
    status: ExecutionStatus.Completed,
    savedAt: 123,
    lastCompletedIndex: 0,
    plan: {
      id,
      mechanism: PlanMechanism.Bytes,
      placement: Placement.PreservePath,
      source: binding,
      destination: { ...binding, adapter: 'sia-storage' },
      createdAt: 1,
      updatedAt: 1,
      totalSize: 10,
      itemCount: 1,
      items: [
        {
          id: 'item',
          state: ItemState.Completed,
          outcome: { kind: 'committed' },
          retryCount: 0,
          selection: { kind: SelectionKind.File, file }
        }
      ]
    },
    progress: {
      completedCount: 1,
      failedCount: 0,
      skippedCount: 0,
      pendingCount: 0,
      unknownCount: 0,
      bytesTransferred: 10,
      totalBytes: 10,
      transferRate: 0
    }
  }
}

/** A finished record of the other mechanism: objects pointed at, no bytes sent. */
function referenceCheckpoint(id: string): TransferCheckpoint {
  const base = checkpoint(id)
  return {
    ...base,
    plan: {
      id,
      mechanism: PlanMechanism.Reference,
      source: base.plan.source,
      destination: base.plan.destination,
      createdAt: 1,
      updatedAt: 1,
      itemCount: 1,
      totalSize: 10,
      items: [
        {
          id: 'item',
          state: ItemState.Completed,
          outcome: { kind: 'committed' },
          objectId: 'object',
          retryCount: 0,
          selection: {
            kind: SelectionKind.Object,
            object: { objectId: 'object', size: 10, metadata: [] },
            policy: {
              metadata: { kind: 'preserve' },
              conflict: 'allow-native-upsert'
            }
          }
        }
      ]
    }
  } as TransferCheckpoint
}

function unstarted(id: string): ByteCheckpoint {
  const draft = checkpoint(id)
  draft.status = ExecutionStatus.Paused
  draft.progress.pendingCount = 1
  draft.progress.completedCount = 0
  draft.progress.bytesTransferred = 0
  draft.lastCompletedIndex = -1
  draft.plan.items[0]!.state = ItemState.Pending
  delete draft.plan.items[0]!.outcome
  return draft
}

function neverStarted(id: string) {
  const item = structuredClone(checkpoint('template').plan.items[0]!)
  item.id = id
  item.state = ItemState.Pending
  item.retryCount = 0
  item.selection.file.id = `source-${id}`
  item.selection.file.name = `${id}.pdf`
  item.selection.file.path = `/${id}.pdf`
  delete item.outcome
  return item
}

function partlyFinished(id: string): ByteCheckpoint {
  const partial = checkpoint(id)
  const item = partial.plan.items[0]!
  // A finished item keeps the attempt id it recorded before its payload, and its object id.
  item.attemptId = 'recorded-attempt'
  item.objectId = 'committed-object'
  partial.plan.items = [item, neverStarted('item-2'), neverStarted('item-3')]
  partial.plan.itemCount = 3
  partial.plan.totalSize = 30
  partial.status = ExecutionStatus.Paused
  partial.lastCompletedIndex = 0
  partial.progress = {
    ...partial.progress,
    completedCount: 1,
    pendingCount: 2,
    unknownCount: 0,
    bytesTransferred: 10,
    totalBytes: 30
  }
  return partial
}

it('cancels a partly finished import once its unfinished files provably never wrote', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, partlyFinished('partial'))
    expect((await listSavedImports(storage))[0]).toMatchObject({
      progress: 'stopped',
      confirmed: 1,
      fileCount: 3,
      removal: { kind: 'cancel' }
    })
    await cancelSavedImport(storage, 'partial')
    expect(await storage.hasItem('transfer:partial')).toBe(false)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('cancels a stale running record whose files never started', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    const partial = partlyFinished('stale')
    partial.status = ExecutionStatus.Running
    await writeFixture(storage, partial)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      progress: 'stopped',
      removal: { kind: 'cancel' }
    })
    await cancelSavedImport(storage, 'stale')
    expect(await storage.hasItem('transfer:stale')).toBe(false)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('cancels a partly finished import whose remaining files never committed', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    const partial = partlyFinished('partial')
    const attempted = partial.plan.items[2]!
    // A rejected or unreadable file records an attempt but a settled outcome.
    attempted.state = ItemState.Failed
    attempted.retryCount = 1
    attempted.retryable = true
    attempted.attemptId = 'attempted-write'
    attempted.outcome = {
      kind: 'known-not-committed',
      reason: 'source-read-failed'
    }
    partial.progress = { ...partial.progress, pendingCount: 1, failedCount: 1 }
    await writeFixture(storage, partial)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      progress: 'stopped',
      confirmed: 1,
      removal: { kind: 'cancel' }
    })
    await cancelSavedImport(storage, 'partial')
    expect(await storage.hasItem('transfer:partial')).toBe(false)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('refuses a partly finished import while a file may still be writing', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    const partial = partlyFinished('partial')
    const attempted = partial.plan.items[2]!
    attempted.state = ItemState.InProgress
    attempted.attemptId = 'in-flight-write'
    // In-progress files count as pending in the saved progress totals.
    partial.progress = { ...partial.progress, pendingCount: 2 }
    await writeFixture(storage, partial)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      progress: 'unclear',
      // An in-progress file is the blocker, not the unknown count: nothing here may
      // be discarded while a write could still land.
      removal: { kind: 'none', why: 'unresolved-file' }
    })
    await expect(cancelSavedImport(storage, 'partial')).rejects.toThrow()
    expect(await storage.hasItem('transfer:partial')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('names the real blocker when a partly finished import cannot be cancelled', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    const partial = partlyFinished('partial')
    partial.plan.items[2]!.state = ItemState.InProgress
    partial.plan.items[2]!.attemptId = 'in-flight-write'
    partial.progress = { ...partial.progress, pendingCount: 2 }
    await writeFixture(storage, partial)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      removal: { kind: 'none', why: 'unresolved-file' }
    })

    await writeFixture(storage, partlyFinished('partial'))
    const uncertainChild = checkpoint('child')
    uncertainChild.plan.source.root = 'preview:partial:item-2:64'
    uncertainChild.status = ExecutionStatus.NeedsReconciliation
    uncertainChild.progress = {
      ...uncertainChild.progress,
      completedCount: 0,
      failedCount: 1,
      unknownCount: 1,
      bytesTransferred: 0
    }
    uncertainChild.lastCompletedIndex = -1
    uncertainChild.plan.items[0]!.state = ItemState.Failed
    uncertainChild.plan.items[0]!.outcome = { kind: 'unknown' }
    await writeFixture(previewStorage(storage), uncertainChild)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      removal: { kind: 'none', why: 'preview-checking' }
    })

    await storage.removeItem('preview:transfer:child')
    await storage.setItem('preview:transfer:broken', { corrupt: true })
    const child = checkpoint('child')
    child.plan.source.root = 'preview:partial:item-2:64'
    await writeFixture(previewStorage(storage), child)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      removal: { kind: 'none', why: 'unreadable-preview' }
    })
  } finally {
    restore()
    await storage.dispose()
  }
})

it('cancels a partly finished import with settled or unstarted previews, and refuses an uncertain one', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, partlyFinished('partial'))
    const child = checkpoint('child')
    child.plan.source.root = 'preview:partial:item-2:64'
    await writeFixture(previewStorage(storage), child)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      removal: { kind: 'cancel' }
    })
    await cancelSavedImport(storage, 'partial')
    expect(await storage.hasItem('transfer:partial')).toBe(false)
    expect(await storage.hasItem('preview:transfer:child')).toBe(false)

    await writeFixture(storage, partlyFinished('partial'))
    const unstartedChild = unstarted('child')
    unstartedChild.plan.source.root = 'preview:partial:item-2:64'
    await writeFixture(previewStorage(storage), unstartedChild)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      removal: { kind: 'cancel' }
    })
    await cancelSavedImport(storage, 'partial')
    expect(await storage.hasItem('transfer:partial')).toBe(false)
    expect(await storage.hasItem('preview:transfer:child')).toBe(false)

    await writeFixture(storage, partlyFinished('partial'))
    const uncertainChild = checkpoint('child')
    uncertainChild.plan.source.root = 'preview:partial:item-2:64'
    uncertainChild.status = ExecutionStatus.NeedsReconciliation
    uncertainChild.progress = {
      ...uncertainChild.progress,
      completedCount: 0,
      failedCount: 1,
      unknownCount: 1,
      bytesTransferred: 0
    }
    uncertainChild.lastCompletedIndex = -1
    uncertainChild.plan.items[0]!.state = ItemState.Failed
    uncertainChild.plan.items[0]!.outcome = { kind: 'unknown' }
    await writeFixture(previewStorage(storage), uncertainChild)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      removal: { kind: 'none', why: 'preview-checking' }
    })
    await expect(cancelSavedImport(storage, 'partial')).rejects.toThrow(
      /preview/i
    )
    expect(await storage.hasItem('transfer:partial')).toBe(true)
    expect(await storage.hasItem('preview:transfer:child')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('offers no cancellation for a finished import, only forgetting', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('done'))
    expect((await listSavedImports(storage))[0]).toMatchObject({
      progress: 'complete',
      removal: { kind: 'forget' }
    })
    await expect(cancelSavedImport(storage, 'done')).rejects.toThrow(
      /already finished/i
    )
    expect(await storage.hasItem('transfer:done')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('cancels an unstarted saved import, not one with a recorded attempt or an active lease', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, unstarted('draft'))
    await storage.setItem('preview-consent:draft', { version: 1 })
    await writeFixture(storage, checkpoint('other'))
    expect(
      (await listSavedImports(storage)).find((row) => row.id === 'draft')
    ).toMatchObject({ progress: 'stopped', removal: { kind: 'cancel' } })
    let release!: () => void
    let acquired!: () => void
    const ready = new Promise<void>((resolve) => {
      acquired = resolve
    })
    const held = browserJobLease.withExclusive(
      'draft',
      () =>
        new Promise<void>((resolve) => {
          release = resolve
          acquired()
        })
    )
    await ready
    try {
      await expect(cancelSavedImport(storage, 'draft')).rejects.toThrow()
    } finally {
      release()
      await held
    }
    expect(await storage.hasItem('transfer:draft')).toBe(true)
    await cancelSavedImport(storage, 'draft')
    expect(await storage.hasItem('transfer:draft')).toBe(false)
    expect(await storage.hasItem('preview-consent:draft')).toBe(false)
    expect(await storage.hasItem('transfer:other')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('never cancels a zero-confirmed import with an uncertain write or linked preview record', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    const draft = unstarted('draft')
    await writeFixture(storage, draft)
    const child = checkpoint('child')
    child.plan.source.root = 'preview:draft:item:64'
    child.status = ExecutionStatus.NeedsReconciliation
    child.progress = {
      ...child.progress,
      completedCount: 0,
      failedCount: 1,
      unknownCount: 1,
      bytesTransferred: 0
    }
    child.lastCompletedIndex = -1
    child.plan.items[0]!.state = ItemState.Failed
    child.plan.items[0]!.outcome = { kind: 'unknown' }
    await writeFixture(previewStorage(storage), child)
    expect(
      (await listSavedImports(storage)).find((row) => row.id === 'draft')
        ?.removal.kind
    ).toBe('none')
    await expect(cancelSavedImport(storage, 'draft')).rejects.toThrow()
    await storage.removeItem('preview:transfer:child')
    draft.plan.items[0]!.state = ItemState.Failed
    draft.plan.items[0]!.outcome = { kind: 'unknown' }
    draft.status = ExecutionStatus.NeedsReconciliation
    draft.progress.pendingCount = 0
    draft.progress.failedCount = 1
    draft.progress.unknownCount = 1
    await writeFixture(storage, draft)
    expect(
      (await listSavedImports(storage)).find((row) => row.id === 'draft')
    ).toMatchObject({ removal: { kind: 'none', why: 'unresolved-file' } })
    await expect(cancelSavedImport(storage, 'draft')).rejects.toThrow()
    expect(await storage.hasItem('transfer:draft')).toBe(true)

    draft.status = ExecutionStatus.Paused
    draft.progress.unknownCount = 0
    draft.progress.failedCount = 0
    draft.plan.items[0]!.state = ItemState.InProgress
    delete draft.plan.items[0]!.outcome
    draft.plan.items[0]!.attemptId = 'in-flight-write'
    await writeFixture(storage, draft)
    expect(
      (await listSavedImports(storage)).find((row) => row.id === 'draft')
        ?.removal.kind
    ).toBe('none')
    await expect(cancelSavedImport(storage, 'draft')).rejects.toThrow()
    expect(await storage.hasItem('transfer:draft')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('names the kind of record it cannot resume instead of calling it unsupported', async () => {
  const storage = await createTransferStorage('test')
  await writeFixture(storage, referenceCheckpoint('job_a'))

  const [row] = await listSavedImports(storage)

  // The record reads; it is the resume that does not apply. Calling it unreadable
  // would contradict the record itself and leave removal as the only answer.
  expect(row?.holds).toBe('objects')
  expect(row?.progress).toBe('complete')
  expect(row?.reason).toBeNull()
  expect(row?.removal).toEqual({ kind: 'discard' })
})

it('says an unfinished copy of stored objects still has work left', async () => {
  const storage = await createTransferStorage('test')
  const draft = referenceCheckpoint('job_a')
  draft.status = ExecutionStatus.Paused
  draft.plan.items[0]!.state = ItemState.Pending
  delete draft.plan.items[0]!.outcome
  draft.plan.items[0]!.objectId = undefined as never
  await writeFixture(storage, draft)

  const [row] = await listSavedImports(storage)

  // The objects may not be pinned yet, so the row cannot say nothing is at stake.
  expect(row?.holds).toBe('objects')
  expect(row?.progress).toBe('stopped')
  expect(row?.removal).toEqual({ kind: 'discard' })
})

it('does not call an unanswered copy finished, and still lists it', async () => {
  const logs = recording()
  const storage = await createTransferStorage('test')
  const draft = referenceCheckpoint('job_a')
  draft.status = ExecutionStatus.Paused
  await writeFixture(storage, draft)
  // The finished check reads a marker from the same store, and a store that fails
  // one read must not turn a record that read into one this screen calls unreadable.
  const failing: Storage = {
    ...storage,
    async getItem(key: string, ...rest: unknown[]) {
      if (String(key).startsWith('review-finished:'))
        throw new Error('store refused the read')
      return storage.getItem(key, ...(rest as []))
    }
  }

  const [row] = await listSavedImports(failing)

  expect(row?.holds).toBe('objects')
  expect(row?.progress).toBe('stopped')
  expect(row?.removal).toEqual({ kind: 'discard' })
  // The listing reports what the screen shows.
  logs.assertLogged({
    category: 'sozos.persist',
    level: 'info',
    message: /0 of them unreadable and 1 of another mechanism/,
    properties: { records: 1, unreadable: 0, unsupported: 1 }
  })
})

it('compacts a finished record it cannot resume, rather than keeping it forever', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, referenceCheckpoint('job_a'))

    // A finished record holds nothing left to check, so every pass that keeps it is
    // a pass that leaves the list as it found it.
    expect(await compactFinishedImports(storage)).toEqual([])
    expect(await storage.getKeys()).toEqual([])
  } finally {
    restore()
    await storage.dispose()
  }
})

it('does not publish a record another pass removed while this one read', async () => {
  const logs = recording()
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  await writeFixture(storage, checkpoint('job_a'))
  // The removal lands between this pass listing the keys and judging the record,
  // which is the one moment the two answers disagree.
  let removed = false
  const racing: Storage = {
    ...storage,
    async getKeys(...args) {
      const keys = await storage.getKeys(...args)
      if (!removed) {
        removed = true
        await storage.removeItem(headerKey('job_a'))
      }
      return keys
    }
  }

  let remaining: string[]
  try {
    remaining = await compactFinishedImports(racing)
  } finally {
    restore()
    await storage.dispose()
  }

  expect(removed).toBe(true)
  expect(remaining).toEqual([])
  // A record that left mid-pass is named once, so a report shows why the list and
  // the store disagreed rather than leaving the next reader to guess.
  logs.assertLogged({
    category: 'sozos.persist',
    level: 'debug',
    message: /compaction found 'job_a' gone before it judged it/
  })
})

it('removes what a record left behind when its header has already gone', async () => {
  const storage = await createTransferStorage('test')
  const restore = installTestLocks()
  try {
    // A removal that stopped after the header: what is left names a job with no
    // record, so no row lists it and no other route can clear it.
    await storage.setItem('transfer-plan:job_a', checkpoint('job_a').plan)
    await storage.setItem('transfer-item:job_a:00000000', { state: 'pending' })
    await storage.setItem('preview-consent:job_a', { version: 1 })

    await expect(
      removeSavedImport(storage, 'job_a', 'discard')
    ).resolves.toBeUndefined()
    expect(await storage.getKeys()).toEqual([])
  } finally {
    restore()
    await storage.dispose()
  }
})

it('does not list a record that left the store before it was described', async () => {
  const storage = await createTransferStorage('test')
  const restore = installTestLocks()
  try {
    await writeFixture(storage, checkpoint('job_a'))
    // The removal lands after the list reads the keys, so the row would describe a
    // record that is not there and offer a removal that removes nothing.
    let removed = false
    const racing: Storage = {
      ...storage,
      async getKeys(...args) {
        const keys = await storage.getKeys(...args)
        if (!removed) {
          removed = true
          await storage.removeItem(headerKey('job_a'))
        }
        return keys
      }
    }

    expect(await listSavedImports(racing)).toEqual([])
  } finally {
    restore()
    await storage.dispose()
  }
})

it('removes nothing and refuses nothing when the record has already gone', async () => {
  const storage = await createTransferStorage('test')
  const restore = installTestLocks()
  try {
    // A press that arrives after the record left: there is nothing to remove, and
    // an error would tell a person their action failed when it had no work left.
    await expect(
      removeSavedImport(storage, 'job_a', 'discard')
    ).resolves.toBeUndefined()
    expect(await storage.getKeys()).toEqual([])
  } finally {
    restore()
    await storage.dispose()
  }
})

it('lists every saved import, including unreadable entries, without deleting or activating one', async () => {
  const storage = await createTransferStorage('test')
  await writeFixture(storage, checkpoint('first'))
  await storage.setItem('transfer:broken', { corrupt: true })
  await writeFixture(storage, { ...checkpoint('second'), savedAt: 456 })
  const rows = await listSavedImports(storage)
  expect(rows.map((row) => [row.id, row.progress])).toEqual([
    ['second', 'complete'],
    ['first', 'complete'],
    ['broken', null]
  ])
  expect(
    (await storage.getKeys()).filter((key) => key.startsWith('transfer:'))
  ).toHaveLength(3)
})

it('forgets only a selected completed local record and leaves unrelated records untouched', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('done'))
    await storage.setItem('review-finished:done', { version: 1, jobId: 'done' })
    await storage.setItem('preview-consent:done', { version: 1 })
    await writeFixture(storage, checkpoint('other'))
    await storage.setItem('foreign:keep', { important: true })
    await forgetSavedImport(storage, 'done')
    expect(await storage.hasItem('transfer:done')).toBe(false)
    expect(await storage.hasItem('review-finished:done')).toBe(false)
    expect(await storage.hasItem('preview-consent:done')).toBe(false)
    expect(await storage.hasItem('transfer:other')).toBe(true)
    expect(await storage.hasItem('foreign:keep')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('forgets a finished all-skipped review only when its explicit finish marker is valid', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    const skipped = checkpoint('skipped')
    skipped.status = ExecutionStatus.Paused
    skipped.progress.completedCount = 0
    skipped.progress.skippedCount = 1
    skipped.progress.bytesTransferred = 0
    skipped.lastCompletedIndex = -1
    skipped.plan.items[0]!.state = ItemState.Skipped
    skipped.plan.items[0]!.outcome = {
      kind: 'known-not-committed',
      reason: 'collision-skipped'
    }
    await writeFixture(storage, skipped)
    expect((await listSavedImports(storage))[0]?.removal).toEqual({
      kind: 'cancel'
    })
    await expect(forgetSavedImport(storage, 'skipped')).rejects.toThrow()
    await storage.setItem('review-finished:skipped', {
      version: 1,
      jobId: 'skipped'
    })
    expect((await listSavedImports(storage))[0]?.removal).toEqual({
      kind: 'forget'
    })
    await forgetSavedImport(storage, 'skipped')
    expect(await storage.hasItem('transfer:skipped')).toBe(false)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('forgets linked confirmed previews but refuses when a preview still needs checking', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    const original = checkpoint('photos')
    const item = original.plan.items[0]!
    item.selection.file.name = 'photo.png'
    item.selection.file.path = '/photo.png'
    item.selection.file.mimeType = 'image/png'
    item.selection.output = {
      name: 'photo.png',
      type: 'image/png',
      size: item.selection.file.size,
      directory: '',
      createdAt: 1,
      updatedAt: 1,
      typeBasis: 'signature',
      timeBasis: 'source'
    }
    item.objectId = 'pinned-original'
    item.receipt = {
      metadataId: 'original',
      contentHash: `sha256:${'0'.repeat(64)}`
    }
    await writeFixture(storage, original)
    await storage.setItem('preview-consent:photos', { version: 1 })
    /* oxlint-disable no-await-in-loop -- each size is its own record, and the test reads them in the order it wrote them */
    for (const size of [64, 512]) {
      const child = structuredClone(original)
      child.jobId = `child-${size}`
      child.plan.id = child.jobId
      child.plan.source.root = `preview:photos:item:${size}`
      await writeFixture(previewStorage(storage), child)
    }
    /* oxlint-enable no-await-in-loop */
    expect((await listSavedImports(storage))[0]).toMatchObject({
      progress: 'complete',
      removal: { kind: 'forget' },
      canResume: false
    })
    await forgetSavedImport(storage, 'photos')
    expect(await storage.hasItem('transfer:photos')).toBe(false)
    expect(await storage.hasItem('preview:transfer:child-64')).toBe(false)
    expect(await storage.hasItem('preview:transfer:child-512')).toBe(false)
    expect(await storage.hasItem('preview-consent:photos')).toBe(false)

    await writeFixture(storage, original)
    await storage.setItem('preview-consent:photos', { version: 1 })
    await writeFixture(previewStorage(storage), {
      ...structuredClone(original),
      jobId: 'child-64',
      plan: {
        ...structuredClone(original.plan),
        id: 'child-64',
        source: { ...original.plan.source, root: 'preview:photos:item:64' }
      }
    })
    expect((await listSavedImports(storage))[0]).toMatchObject({
      progress: 'previews-pending',
      // The previews are the only evidence of what it read, and they are not
      // checked yet, so the record stays until they are.
      removal: { kind: 'none', why: 'preview-checking' },
      canResume: true
    })
    await expect(forgetSavedImport(storage, 'photos')).rejects.toThrow(
      /image previews still need checking/i
    )
    expect(await storage.hasItem('transfer:photos')).toBe(true)
    expect(await storage.hasItem('preview:transfer:child-64')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('preserves a completed original when its linked preview outcome is uncertain', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('done'))
    const child = checkpoint('preview-child')
    child.plan.source.root = 'preview:done:item:64'
    child.status = ExecutionStatus.NeedsReconciliation
    child.progress.completedCount = 0
    child.progress.failedCount = 1
    child.progress.unknownCount = 1
    child.progress.bytesTransferred = 0
    child.lastCompletedIndex = -1
    child.plan.items[0]!.state = ItemState.Failed
    child.plan.items[0]!.outcome = { kind: 'unknown' }
    await writeFixture(previewStorage(storage), child)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      progress: 'unclear',
      removal: { kind: 'none', why: 'check-results' }
    })
    await expect(forgetSavedImport(storage, 'done')).rejects.toThrow(
      /preview is unfinished/i
    )
    expect(await storage.hasItem('transfer:done')).toBe(true)
    expect(
      (await readStoredCheckpoint(previewStorage(storage), 'preview-child'))!
        .plan.items
    ).toEqual(child.plan.items)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('does not treat another job with an overlapping identifier as a linked preview', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('done'))
    const unrelated = checkpoint('other-child')
    unrelated.plan.source.root = 'preview:done:other:item:64'
    await writeFixture(previewStorage(storage), unrelated)
    await forgetSavedImport(storage, 'done')
    expect(await storage.hasItem('transfer:done')).toBe(false)
    expect(await storage.hasItem('preview:transfer:other-child')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('keeps a terminal parent when unreadable preview evidence cannot be attributed safely', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('done'))
    await storage.setItem('preview:transfer:unreadable', { corrupt: true })
    expect((await listSavedImports(storage))[0]).toMatchObject({
      progress: 'previews-unresolved',
      removal: { kind: 'none', why: 'preview-checking' }
    })
    await expect(forgetSavedImport(storage, 'done')).rejects.toThrow()
    expect(await storage.hasItem('transfer:done')).toBe(true)
    expect(await storage.hasItem('preview:transfer:unreadable')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('refuses cleanup while the original import lock is held by another tab', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  let release!: () => void
  let acquired!: () => void
  const ready = new Promise<void>((resolve) => {
    acquired = resolve
  })
  try {
    await writeFixture(storage, checkpoint('done'))
    const held = browserJobLease.withExclusive(
      'done',
      () =>
        new Promise<void>((resolve) => {
          release = resolve
          acquired()
        })
    )
    await ready
    try {
      await expect(forgetSavedImport(storage, 'done')).rejects.toThrow()
      expect(await storage.hasItem('transfer:done')).toBe(true)
    } finally {
      release()
      await held
    }
  } finally {
    restore()
    await storage.dispose()
  }
})

it('refuses to forget an uncertain or unreadable import without changing its evidence', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    const uncertain = checkpoint('uncertain')
    uncertain.plan.items[0]!.state = ItemState.Failed
    uncertain.plan.items[0]!.outcome = { kind: 'unknown' }
    uncertain.progress.completedCount = 0
    uncertain.progress.failedCount = 1
    uncertain.progress.unknownCount = 1
    uncertain.progress.bytesTransferred = 0
    uncertain.lastCompletedIndex = -1
    uncertain.status = ExecutionStatus.NeedsReconciliation
    await writeFixture(storage, uncertain)
    await storage.setItem('transfer:broken', { corrupt: true })
    await expect(forgetSavedImport(storage, 'uncertain')).rejects.toThrow(
      /needs checking/i
    )
    await expect(forgetSavedImport(storage, 'broken')).rejects.toThrow()
    expect(
      (await readStoredCheckpoint(storage, 'uncertain'))!.plan.items[0]!.outcome
    ).toEqual({ kind: 'unknown' })
    expect(await storage.getItem('transfer:broken')).toEqual({ corrupt: true })
  } finally {
    restore()
    await storage.dispose()
  }
})

it('explains why a record cannot be read and lets it be removed, but only while it stays unreadable', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await storage.setItem('transfer:broken', {
      version: 0,
      jobId: 'broken',
      status: ExecutionStatus.Paused
    })
    await storage.setItem('transfer-plan:broken', { nonsense: true })
    // A readable record in the same browser must not be removable this way.
    await writeFixture(storage, unstarted('readable'))

    const rows = await listSavedImports(storage)
    const broken = rows.find((row) => row.id === 'broken')!
    expect(broken.progress).toBeNull()
    expect(broken.holds).toBeNull()
    expect(broken.removal).toEqual({ kind: 'discard' })
    expect(broken.reason).toMatch(/Invalid saved import/)
    expect(rows.find((row) => row.id === 'readable')!.removal.kind).toBe(
      'cancel'
    )

    const readable = await import('@/lib/saved-imports')
    await expect(
      readable.discardUnreadableImport(storage, 'readable')
    ).rejects.toThrow(/can be read/)
    expect(await readStoredCheckpoint(storage, 'readable')).toBeTruthy()

    await readable.discardUnreadableImport(storage, 'broken')
    expect(await storage.hasItem('transfer:broken')).toBe(false)
    expect(await storage.hasItem('transfer-plan:broken')).toBe(false)
    expect((await listSavedImports(storage)).map((row) => row.id)).toEqual([
      'readable'
    ])
  } finally {
    restore()
    await storage.dispose()
  }
})

it('removes the preview journal this build writes beside a finished import', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    const original = checkpoint('photos')
    await writeFixture(storage, original)
    await storage.setItem('preview-consent:photos', { version: 1 })
    const child = structuredClone(original)
    child.jobId = 'child-all'
    child.plan.id = 'child-all'
    child.plan.source.root = 'preview:photos'
    await writeFixture(previewStorage(storage), child)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      removal: { kind: 'forget' }
    })
    await forgetSavedImport(storage, 'photos')
    expect(await storage.hasItem('transfer:photos')).toBe(false)
    // A preview this import wrote is part of what it leaves behind.
    expect(await storage.hasItem('preview:transfer:child-all')).toBe(false)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('compacts a finished import into the confirmations it earned, then forgets the journal', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    const done = checkpoint('done')
    done.savedAt = 987
    await writeFixture(storage, done)
    await storage.setItem('review-finished:done', { version: 1, jobId: 'done' })
    await compactFinishedImports(storage)
    // The journal is gone: header, plan and per-item records with it.
    expect(
      (await storage.getKeys()).filter((key) => key.includes('done'))
    ).toEqual([])
    const history = await confirmedCopyHistory(
      storage,
      done.plan.source,
      done.plan.destination
    )
    expect([...history.values()]).toEqual([
      {
        fileId: 'file',
        path: '/file.pdf',
        size: 10,
        modifiedTime: 1,
        revision: null,
        converted: false,
        confirmedAt: 987
      }
    ])
    // Nothing is listed afterwards: a finished import is no longer a record.
    expect(await listSavedImports(storage)).toEqual([])
  } finally {
    restore()
    await storage.dispose()
  }
})

it('never compacts an unfinished import, an unreadable one, or one whose previews are unsettled', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, unstarted('draft'))
    await storage.setItem('transfer:broken', { corrupt: true })
    // A consented import whose preview is still waiting keeps its journal.
    await writeFixture(storage, checkpoint('waiting'))
    await storage.setItem('preview-consent:waiting', { version: 1 })
    // An import whose preview outcome is uncertain keeps its journal too.
    await writeFixture(storage, checkpoint('uncertain'))
    const child = checkpoint('preview-child')
    child.plan.source.root = 'preview:uncertain:item:64'
    child.plan.items[0]!.state = ItemState.Failed
    child.plan.items[0]!.outcome = { kind: 'unknown' }
    await writeFixture(previewStorage(storage), child)
    const remaining = await compactFinishedImports(storage)
    const keys = await storage.getKeys()
    for (const id of ['draft', 'broken', 'waiting', 'uncertain'])
      expect(keys.some((key) => key === `transfer:${id}`)).toBe(true)
    expect(remaining.sort()).toEqual([
      'broken',
      'draft',
      'uncertain',
      'waiting'
    ])
    expect(await storage.hasItem('preview:transfer:preview-child')).toBe(true)
    expect(keys.filter((key) => key.startsWith('confirmed:'))).toEqual([])
  } finally {
    restore()
    await storage.dispose()
  }
})

it('leaves a finished import untouched while another tab holds its lease', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('busy'))
    const holding = browserJobLease.withExclusive('busy', async () => {
      // Whoever holds the lock is already deciding this record's fate, so the
      // pass must not report it back as something a person still has to see.
      expect(await compactFinishedImports(storage)).toEqual([])
    })
    await holding
    expect(await storage.hasItem('transfer:busy')).toBe(true)
    // Once the lease is free the same pass finishes the job.
    expect(await compactFinishedImports(storage)).toEqual([])
    expect(await storage.hasItem('transfer:busy')).toBe(false)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('writes the confirmation before it deletes anything, and repeats without duplicating', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    const done = checkpoint('done')
    await writeFixture(storage, done)
    const setItem = storage.setItem.bind(storage)
    storage.setItem = async (key: string, value: never) => {
      if (key.startsWith('confirmed:')) throw new Error('write failed')
      return setItem(key, value)
    }
    await compactFinishedImports(storage)
    // The failed confirmation left the journal in place.
    expect(await storage.hasItem('transfer:done')).toBe(true)
    storage.setItem = setItem
    await compactFinishedImports(storage)
    await compactFinishedImports(storage)
    expect(await storage.hasItem('transfer:done')).toBe(false)
    const history = await confirmedCopyHistory(
      storage,
      done.plan.source,
      done.plan.destination
    )
    expect(history.size).toBe(1)
    expect(
      (await storage.getKeys()).filter((key) => key.startsWith('confirmed:'))
    ).toHaveLength(1)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('says which record it cannot read, and why, so the row is explained in the report too', async () => {
  const logs = recording()
  const storage = await createTransferStorage('test')
  try {
    await storage.setItem('transfer:broken', { corrupt: true })
    await writeFixture(storage, checkpoint('fine'))
    await listSavedImports(storage)
    logs.assertLogged({
      category: 'sozos.persist',
      level: 'warning',
      message: /saved import 'broken' cannot be read: /,
      properties: { id: 'broken' }
    })
    // The pass itself is one line, so a report says how much of the list was blind.
    logs.assertLogged({
      category: 'sozos.persist',
      level: 'info',
      message: /read 2 saved import\(s\), 1 of them unreadable/,
      properties: { records: 2, unreadable: 1 }
    })
  } finally {
    await storage.dispose()
  }
})

it('says what compaction removed and what it kept, so a record cannot vanish unseen', async () => {
  const logs = recording()
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('done'))
    await writeFixture(storage, unstarted('waiting'))
    expect(await compactFinishedImports(storage)).toEqual(['waiting'])
    logs.assertLogged({
      category: 'sozos.persist',
      level: 'info',
      message:
        /compaction removed 1 record\(s\), kept 1, deferred 0, and failed on 0/,
      properties: { cleared: 1, kept: 1 }
    })
    logs.assertLogged({
      category: 'sozos.persist',
      level: 'debug',
      message: /compaction keeps 'waiting': it is not a finished copy/,
      properties: { status: 'paused', mechanism: 'bytes' }
    })
  } finally {
    restore()
    await storage.dispose()
  }
})

it('names the removal route that ran, and the one that was refused', async () => {
  const logs = recording()
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('done'))
    await writeFixture(storage, unstarted('waiting'))
    await storage.setItem('transfer:broken', { corrupt: true })

    await removeSavedImport(storage, 'done', 'forget')
    logs.assertLogged({
      category: 'sozos.persist',
      level: 'info',
      message: /removed saved import 'done' by 'forgetting'/
    })

    // A record this browser refuses to parse leaves by the one route that can
    // remove it without the proof the other two need.
    await removeSavedImport(storage, 'broken', 'discard')
    logs.assertLogged({
      category: 'sozos.persist',
      level: 'info',
      message: /removed saved import 'broken' by 'discarding'/
    })

    await expect(
      removeSavedImport(storage, 'waiting', 'forget')
    ).rejects.toThrow()
    logs.assertLogged({
      category: 'sozos.persist',
      level: 'warning',
      message: /kept saved import 'waiting': 'forgetting' was refused: /,
      properties: { id: 'waiting' }
    })
    expect(await storage.hasItem('transfer:waiting')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('counts a record it left to another holder, so the pass cannot report nothing moved', async () => {
  const logs = recording()
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  let release!: () => void
  let acquired!: () => void
  const ready = new Promise<void>((resolve) => {
    acquired = resolve
  })
  try {
    await writeFixture(storage, checkpoint('done'))
    // A thumbnail job or another tab holds the same per-job lock. Its record is not
    // this pass's to judge, and the count says so rather than reporting an empty pass.
    const holder = browserJobLease.withExclusive(
      'done',
      () =>
        new Promise<void>((resolve) => {
          release = resolve
          acquired()
        })
    )
    await ready
    try {
      expect(await compactFinishedImports(storage)).toEqual([])
    } finally {
      release()
      await holder
    }
    logs.assertLogged({
      category: 'sozos.persist',
      level: 'info',
      message:
        /compaction removed 0 record\(s\), kept 0, deferred 1, and failed on 0/,
      properties: { cleared: 0, kept: 0, deferred: 1, failed: 0 }
    })
    expect(await storage.hasItem('transfer:done')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('reports a compaction that failed inside the record as a failure, and keeps the record listed', async () => {
  const logs = recording()
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('done'))
    // A store that refuses the first removal compaction makes, which is what a full
    // quota looks like. Nobody else holds this record, so the pass has to own it.
    const failing = Object.create(storage) as Storage
    failing.removeItem = async (key: string) => {
      if (key === headerKey('done')) throw new Error('quota exceeded')
      return storage.removeItem(key)
    }
    expect(await compactFinishedImports(failing)).toEqual(['done'])
    logs.assertLogged({
      category: 'sozos.persist',
      level: 'warning',
      message: /compaction could not finish 'done': 'quota exceeded'/
    })
    logs.assertLogged({
      category: 'sozos.persist',
      level: 'info',
      message:
        /compaction removed 0 record\(s\), kept 1, deferred 0, and failed on 1/
    })
    expect(await storage.hasItem('transfer:done')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('keeps the pass going when the re-read after a failure cannot be answered', async () => {
  const logs = recording()
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('done'))
    await writeFixture(storage, unstarted('waiting'))
    // The same store fails the removal and then the read that would say whether the
    // record is still there, which is a connection that has already gone.
    const failing = Object.create(storage) as Storage
    failing.removeItem = async (key: string) => {
      if (key === headerKey('done')) throw new Error('connection closed')
      return storage.removeItem(key)
    }
    failing.hasItem = async (key: string) => {
      if (key === headerKey('done')) throw new Error('connection closed')
      return storage.hasItem(key)
    }
    // Both records are judged, so the record after the failing one is not lost, and
    // the summary that says so is written at all.
    expect(await compactFinishedImports(failing)).toEqual(['done', 'waiting'])
    logs.assertLogged({
      category: 'sozos.persist',
      level: 'info',
      message:
        /compaction removed 0 record\(s\), kept 2, deferred 0, and failed on 1/
    })
    expect(await storage.hasItem('transfer:done')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

/**
 * A record can read and still fail to be described: the row needs the review
 * marker, the preview consent and its preview evidence. Removing the local record is
 * how a person escapes a record nothing can be said about, and it also destroys the
 * only proof of a write nobody confirmed, so it is offered for a record that cannot
 * be read and not for one that could not be described this time.
 */
it('keeps the removal route off a record it could not describe', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, unstarted('failing'))
    // The store answers the record and then fails a later read of the same record.
    const failing = new Proxy(storage, {
      get(object, key, receiver) {
        if (key === 'getItem')
          return async (itemKey: string) => {
            if (itemKey === 'review-finished:failing')
              throw new Error('the store went away')
            return object.getItem(itemKey)
          }
        return Reflect.get(object, key, receiver)
      }
    })

    const row = (await listSavedImports(failing)).find(
      (each) => each.id === 'failing'
    )!
    expect(row.progress).toBeNull()
    expect(row.removal).toEqual({ kind: 'none', why: 'undescribed' })

    const readable = await import('@/lib/saved-imports')
    await expect(
      readable.discardUnreadableImport(failing, 'failing')
    ).rejects.toThrow(/Reload the saved imports/)
    expect(await storage.hasItem('transfer:failing')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

/**
 * The keys of the preview journal are read before any row is built, so a store that
 * cannot name them refuses the list instead of describing rows against a journal it
 * never read.
 */
it('refuses the list when the store cannot name what it holds', async () => {
  const storage = await createTransferStorage('test')
  await writeFixture(storage, checkpoint('first'))
  const failing = new Proxy(storage, {
    get(object, key, receiver) {
      if (key === 'getKeys')
        return async () => {
          throw new Error('the store went away')
        }
      return Reflect.get(object, key, receiver)
    }
  })
  await expect(listSavedImports(failing)).rejects.toThrow(/the store went away/)
})
