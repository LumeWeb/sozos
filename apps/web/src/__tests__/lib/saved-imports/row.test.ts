import { expect, it } from 'vitest'
import type { Storage } from 'unstorage'
import {
  createTransferStorage,
  headerKey,
  previewKey,
  readStoredCheckpoint
} from '@sozos/persist'
import { ExecutionStatus, ItemState, OUTCOME } from '@sozos/contracts'

import { installTestLocks } from '@/__tests__/test-utils/locks'
import { forgetSavedImport, listSavedImports } from '@/lib/saved-imports'
import { previewStorage } from '@/lib/thumbnail-jobs'

/** Records every line this module writes, so a test reads the report a person would. */
import {
  checkpoint,
  partlyFinished,
  partlyRefused,
  refusedRun,
  previewOf,
  previewStoredAs,
  recording,
  referenceCheckpoint,
  unstarted,
  writeFixture
} from './fixtures'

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
    const uncertainChild = previewOf(
      'partial',
      partlyFinished('partial'),
      'item-2',
      '64'
    )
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
    uncertainChild.plan.items[0]!.outcome = { kind: OUTCOME.unknown }
    await writeFixture(previewStorage(storage), uncertainChild)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      removal: { kind: 'none', why: 'preview-checking' }
    })

    await storage.removeItem(previewKey(uncertainChild.plan.id))
    // The record's own preview journal, which will not read.
    await storage.setItem(
      previewKey(previewOf('partial', partlyFinished('partial')).plan.id),
      { corrupt: true }
    )
    expect((await listSavedImports(storage))[0]).toMatchObject({
      removal: { kind: 'none', why: 'unreadable-preview' }
    })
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

it('owns a preview journal whose key carries a generated job id', async () => {
  const storage = await createTransferStorage('test')
  try {
    const partial = partlyFinished('partial')
    await writeFixture(storage, partial)
    const preview = previewStoredAs('partial', partial, 'job_4f1c')
    preview.status = ExecutionStatus.NeedsReconciliation
    preview.progress = {
      ...preview.progress,
      completedCount: 0,
      failedCount: 1,
      unknownCount: 1,
      bytesTransferred: 0
    }
    preview.lastCompletedIndex = -1
    preview.plan.items[0]!.state = ItemState.Failed
    preview.plan.items[0]!.outcome = { kind: OUTCOME.unknown }
    await writeFixture(previewStorage(storage), preview)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      removal: { kind: 'none', why: 'preview-checking' }
    })
  } finally {
    await storage.dispose()
  }
})

it('owns a preview journal an older build wrote one item at a time', async () => {
  const storage = await createTransferStorage('test')
  try {
    const partial = partlyFinished('partial')
    await writeFixture(storage, partial)
    const preview = previewStoredAs('partial', partial, 'job_71c2')
    preview.plan.source.root = 'preview:partial:item:64'
    preview.status = ExecutionStatus.NeedsReconciliation
    preview.progress = {
      ...preview.progress,
      completedCount: 0,
      failedCount: 0,
      unknownCount: 1,
      bytesTransferred: 0
    }
    preview.lastCompletedIndex = -1
    preview.plan.items[0]!.state = ItemState.Failed
    preview.plan.items[0]!.outcome = { kind: OUTCOME.unknown }
    await writeFixture(previewStorage(storage), preview)
    // The per-item and per-size roots an older build wrote are still this record's,
    // so an unsettled one keeps it from leaving.
    expect((await listSavedImports(storage))[0]).toMatchObject({
      removal: { kind: 'none', why: 'preview-checking' }
    })
  } finally {
    await storage.dispose()
  }
})

it('reads each preview record once for a whole listing', async () => {
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('first'))
    await writeFixture(storage, checkpoint('second'))
    // Two records about different items, so they land together rather than in turn.
    await Promise.all(
      ['child-a', 'child-b'].map((id) =>
        writeFixture(
          previewStorage(storage),
          previewOf('first', checkpoint('first'), id)
        )
      )
    )
    const previewReads: string[] = []
    const counted = new Proxy(storage, {
      get(object, key, receiver) {
        if (key !== 'getItem') return Reflect.get(object, key, receiver)
        return async (itemKey: string) => {
          if (itemKey.startsWith('preview:transfer:'))
            previewReads.push(itemKey)
          return object.getItem(itemKey)
        }
      }
    })
    const rows = await listSavedImports(counted)
    // Two rows, two preview records, and each record answered once for the listing:
    // describing a row must not re-read the evidence another row already needed.
    expect(rows).toHaveLength(2)
    expect(previewReads.sort()).toEqual([
      'preview:transfer:preview:first:child-a',
      'preview:transfer:preview:first:child-b'
    ])
  } finally {
    await storage.dispose()
  }
})

it('does not treat another job with an overlapping identifier as a linked preview', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('done'))
    // A sibling whose identifier begins with this record's is another record.
    await writeFixture(storage, checkpoint('done-other'))
    const sibling = previewOf(
      'done-other',
      checkpoint('done-other'),
      'item',
      '64'
    )
    await writeFixture(previewStorage(storage), sibling)
    await forgetSavedImport(storage, 'done')
    expect(await storage.hasItem('transfer:done')).toBe(false)
    expect(await storage.hasItem(previewKey(sibling.plan.id))).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('reads no preview journal for a listing whose rows never ask about previews', async () => {
  const storage = await createTransferStorage('test')
  try {
    // An object copy has no previews, so composing the journal for its row is a read
    // that no row can use.
    await writeFixture(storage, referenceCheckpoint('objects'))
    await writeFixture(
      previewStorage(storage),
      previewOf('objects', checkpoint('objects'))
    )
    const previewReads: string[] = []
    const counted = new Proxy(storage, {
      get(object, key, receiver) {
        if (key !== 'getItem') return Reflect.get(object, key, receiver)
        return async (itemKey: string) => {
          if (itemKey.startsWith('preview:')) previewReads.push(itemKey)
          return object.getItem(itemKey)
        }
      }
    })
    expect(await listSavedImports(counted)).toHaveLength(1)
    expect(previewReads).toEqual([])
  } finally {
    await storage.dispose()
  }
})

it('leaves an id it cannot attribute out of a record’s row', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('done'))
    // An id with no plan behind it: nothing parses it as this record's own preview,
    // so an over-eager reader must not turn it into this record's evidence.
    await storage.setItem('preview:transfer:unparsed', { corrupt: true })
    expect((await listSavedImports(storage))[0]).toMatchObject({
      progress: 'complete',
      removal: { kind: 'forget' }
    })
  } finally {
    restore()
    await storage.dispose()
  }
})

it('attributes a preview by its key and says when its own record disagrees', async () => {
  const logs = recording()
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('done'))
    // The store indexes by key, so a journal whose key names this record is its
    // evidence even when the record it holds was written naming another root.
    const child = previewOf('done', checkpoint('done'))
    child.plan.source.root = 'preview:elsewhere'
    await writeFixture(previewStorage(storage), child)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      progress: 'complete',
      removal: { kind: 'forget' }
    })
    logs.assertLogged({
      category: 'sozos.persist',
      level: 'warning',
      message: /names another root/
    })
    await forgetSavedImport(storage, 'done')
    expect(await storage.hasItem(previewKey(child.plan.id))).toBe(false)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('leaves unreadable evidence that names no record out of a record’s row', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('done'))
    // A key no record's id names cannot be evidence about any record, so one
    // journal that will not read must not hold every other record in the browser.
    await storage.setItem('preview:transfer:unreadable', { corrupt: true })
    expect((await listSavedImports(storage))[0]).toMatchObject({
      progress: 'complete',
      removal: { kind: 'forget' }
    })
    await forgetSavedImport(storage, 'done')
    expect(await storage.hasItem('transfer:done')).toBe(false)
    // Nothing removes it, because nothing can say whose it is.
    expect(await storage.hasItem('preview:transfer:unreadable')).toBe(true)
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

    await writeFixture(
      previewStorage(storage),
      previewOf('broken', checkpoint('broken'))
    )
    const removed: string[] = []
    const watched = new Proxy(storage, {
      get(target, prop, receiver) {
        if (prop !== 'removeItem') return Reflect.get(target, prop, receiver)
        return async (key: string) => {
          removed.push(key)
          return target.removeItem(key)
        }
      }
    })
    await readable.discardUnreadableImport(watched, 'broken')
    // Contents first: an interrupted removal leaves a journal that refuses to load
    // rather than keys no reader can reach.
    expect(
      removed.indexOf('preview:transfer-plan:preview:broken')
    ).toBeLessThan(removed.indexOf('preview:transfer:preview:broken'))
    // The record's preview journal is reachable only through its own key, so discarding
    // the record leaves none of it behind.
    expect(
      (await storage.getKeys()).filter((key) => key.startsWith('preview:'))
    ).toEqual([])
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

it('says how many of a stopped import’s files the source would not open', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, partlyRefused('refused'))
    const row = (await listSavedImports(storage))[0]!
    // The refused file was chosen and stays part of the selection, so the count is
    // three and the row separates what landed from what nothing could copy.
    expect(row).toMatchObject({
      fileCount: 3,
      confirmed: 1,
      unreadable: 1,
      progress: 'stopped'
    })
  } finally {
    restore()
  }
})

it('calls a run that copied what it could finished, not stopped', async () => {
  // The run ended: one file landed, one the source would not read, nothing left to do.
  // A status of CompletedWithErrors is how the engine says the run ended without every
  // file landing, and the row's job is to say whether anything is still owed.
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, refusedRun('refused-run'))
    const row = (await listSavedImports(storage))[0]!
    expect(row).toMatchObject({
      fileCount: 2,
      confirmed: 1,
      unreadable: 1,
      progress: 'complete',
      canResume: false
    })
  } finally {
    restore()
  }
})
