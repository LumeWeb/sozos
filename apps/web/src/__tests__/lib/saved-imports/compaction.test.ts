import { expect, it } from 'vitest'
import type { Storage } from 'unstorage'
import {
  confirmedCopyHistory,
  createTransferStorage,
  headerKey,
  previewKey
} from '@sozos/persist'
import {
  ExecutionStatus,
  ItemState,
  OUTCOME,
  NOT_COMMITTED,
  PlanMechanism
} from '@sozos/contracts'
import { browserJobLease } from '@sozos/transfer'
import { installTestLocks } from '@/__tests__/test-utils/locks'
import { compactFinishedImports, listSavedImports } from '@/lib/saved-imports'
import { previewStorage } from '@/lib/thumbnail-jobs'

/** Records every line this module writes, so a test reads the report a person would. */
import {
  checkpoint,
  imageCheckpoint,
  refusedReview,
  refusedRun,
  partlyFinished,
  previewOf,
  recording,
  referenceCheckpoint,
  unstarted,
  writeFixture
} from './fixtures'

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
  let after: string[] = []
  try {
    remaining = await compactFinishedImports(racing)
    after = await storage.getKeys()
  } finally {
    restore()
    await storage.dispose()
  }

  expect(removed).toBe(true)
  expect(remaining).toEqual([])
  // Nothing was judged under the lock, so nothing is published: the pass writes no
  // copy history for a record it never saw, and it leaves no record behind either.
  expect(after.filter((key) => key.startsWith('confirmed:'))).toEqual([])
  expect(after).not.toContain(headerKey('job_a'))
  // A record that left mid-pass is named once, so a report shows why the list and
  // the store disagreed rather than leaving the next reader to guess.
  logs.assertLogged({
    category: 'sozos.persist',
    level: 'debug',
    message: /compaction found 'job_a' gone before it judged it/
  })
})

it('reads each preview journal once for a whole pass', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('first'))
    await writeFixture(storage, checkpoint('second'))
    await writeFixture(
      previewStorage(storage),
      previewOf('first', checkpoint('first'), 'a')
    )
    await writeFixture(
      previewStorage(storage),
      previewOf('second', checkpoint('second'), 'b')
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
    await compactFinishedImports(counted)
    // Two records, two journals, and each journal read once for the pass: a pass that
    // rescans the journal per record costs records × journals on every mount.
    expect(previewReads.sort()).toEqual([
      'preview:transfer:preview:first:a',
      'preview:transfer:preview:second:b'
    ])
  } finally {
    restore()
    await storage.dispose()
  }
})

it('keeps the pass going when a record cannot say whether it finished', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    // A record whose finishedness needs the review marker: a completed header needs no
    // read, so only this shape reaches the marker the store is about to refuse.
    const unmarked = checkpoint('failing')
    unmarked.status = ExecutionStatus.Paused
    unmarked.progress.completedCount = 0
    unmarked.progress.skippedCount = 1
    unmarked.progress.bytesTransferred = 0
    unmarked.lastCompletedIndex = -1
    unmarked.plan.items[0]!.state = ItemState.Skipped
    unmarked.plan.items[0]!.outcome = {
      kind: OUTCOME.knownNotCommitted,
      reason: NOT_COMMITTED.collisionSkipped
    }
    await writeFixture(storage, unmarked)
    await storage.setItem('review-finished:failing', {
      version: 1,
      jobId: 'failing'
    })
    await writeFixture(storage, checkpoint('passing'))
    const failing = new Proxy(storage, {
      get(object, key, receiver) {
        if (key !== 'getItem') return Reflect.get(object, key, receiver)
        return async (itemKey: string) => {
          if (itemKey === 'review-finished:failing')
            throw new Error('the store went away')
          return object.getItem(itemKey)
        }
      }
    })
    const remaining = await compactFinishedImports(failing)
    // The record that could not be judged stays listed; the one after it is compacted.
    expect(remaining).toEqual(['failing'])
    expect(await storage.hasItem('transfer:passing')).toBe(false)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('does not report a record another tab removed under the pass lock', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('gone'))
    let reads = 0
    const vanishing = new Proxy(storage, {
      get(object, key, receiver) {
        if (key !== 'getItem') return Reflect.get(object, key, receiver)
        return async (itemKey: string) => {
          if (itemKey === headerKey('gone') && reads++ > 0) return null
          return object.getItem(itemKey)
        }
      }
    })
    const remaining = await compactFinishedImports(vanishing)
    // It was a record when the pass listed keys and is not one when it holds the lock,
    // so publishing it would tell a person about an import that has already left.
    expect(remaining).toEqual([])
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

it('re-reads a record’s own previews after it takes the lock', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('done'))
    // Preview generation writes its journal under its own lease, so a journal can
    // land after the pass listed the store and before the record's lock is taken. A
    // snapshot from before the lock cannot say what is there now.
    const late = previewOf('done', partlyFinished('done'))
    let listings = 0
    const counted = new Proxy(storage, {
      get(object, key, receiver) {
        if (key !== 'getKeys') return Reflect.get(object, key, receiver)
        return async (...args: unknown[]) => {
          const keys = await (
            object.getKeys as (...a: unknown[]) => Promise<string[]>
          )(...args)
          listings += 1
          if (listings === 1) {
            await writeFixture(previewStorage(storage), late)
            return keys
          }
          return keys
        }
      }
    }) as typeof storage

    expect(await compactFinishedImports(counted)).toEqual(['done'])
    expect(await storage.hasItem('transfer:done')).toBe(true)
    expect(await storage.hasItem(previewKey(late.plan.id))).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('collects a preview journal whose record a removal never got back to', async () => {
  const logs = recording()
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    // A removal deletes the record before the journals it wrote, so a removal that
    // stopped between the two leaves evidence no listing can name again.
    const orphan = previewOf('gone', checkpoint('gone'))
    await writeFixture(previewStorage(storage), orphan)
    expect(await compactFinishedImports(storage)).toEqual([])
    expect(await storage.hasItem(previewKey(orphan.plan.id))).toBe(false)
    logs.assertLogged({
      category: 'sozos.persist',
      level: 'info',
      message: /collected 1 orphaned preview journal/
    })
  } finally {
    restore()
    await storage.dispose()
  }
})

it('compacts a finished review whose every file the source would not open', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, refusedReview('refused'))
    await storage.setItem('review-finished:refused', {
      version: 1,
      jobId: 'refused'
    })
    // The review is finished and nothing was written, so the record is not the only
    // account of anything: a refusal is as settled as a collision the person chose.
    expect(await compactFinishedImports(storage)).toEqual([])
    expect(
      (await storage.getKeys()).some((k) => k === headerKey('refused'))
    ).toBe(false)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('compacts a run that copied what it could and ended', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, refusedRun('refused-run'))
    // The engine ended the run with one file the source would not read. Nothing is
    // owed, so the record is what a pass may collect — and the file that landed keeps
    // its confirmation.
    expect(await compactFinishedImports(storage)).toEqual([])
    const keys = await storage.getKeys()
    expect(keys).not.toContain(headerKey('refused-run'))
    expect(keys.filter((key) => key.startsWith('confirmed:'))).toHaveLength(1)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('keeps a run that ended with a file nobody can vouch for', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    const uncertain = refusedRun('uncertain-run')
    // The same status, but one file failed at the destination: the item check is what
    // separates a settled run from one that needs checking.
    uncertain.plan.items[1] = {
      ...uncertain.plan.items[1]!,
      state: ItemState.Failed,
      outcome: {
        kind: OUTCOME.knownNotCommitted,
        reason: NOT_COMMITTED.destinationRejected
      },
      retryable: false
    }
    // A failed file is in the plan's total: it was a file the run meant to send.
    uncertain.plan.totalSize = 20
    uncertain.progress = {
      ...uncertain.progress,
      failedCount: 1,
      skippedCount: 0,
      totalBytes: 20
    }
    await writeFixture(storage, uncertain)
    expect(await compactFinishedImports(storage)).toEqual(['uncertain-run'])
    expect(await storage.hasItem(headerKey('uncertain-run'))).toBe(true)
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
    await writeFixture(storage, imageCheckpoint('waiting'))
    await storage.setItem('preview-consent:waiting', { version: 1 })
    // An import whose preview outcome is uncertain keeps its journal too.
    await writeFixture(storage, checkpoint('uncertain'))
    const child = previewOf(
      'uncertain',
      checkpoint('preview-child'),
      'item',
      '64'
    )
    child.plan.items[0]!.state = ItemState.Failed
    child.plan.items[0]!.outcome = { kind: OUTCOME.unknown }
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
    expect(await storage.hasItem(previewKey(child.plan.id))).toBe(true)
    expect(keys.filter((key) => key.startsWith('confirmed:'))).toEqual([])
  } finally {
    restore()
    await storage.dispose()
  }
})

it('keeps the pass going when a record cannot say whether it finished', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    // A record whose finishedness needs the review marker: a completed header needs no
    // read, so only this shape reaches the marker the store is about to refuse.
    const unmarked = checkpoint('failing')
    unmarked.status = ExecutionStatus.Paused
    unmarked.progress.completedCount = 0
    unmarked.progress.skippedCount = 1
    unmarked.progress.bytesTransferred = 0
    unmarked.lastCompletedIndex = -1
    unmarked.plan.items[0]!.state = ItemState.Skipped
    unmarked.plan.items[0]!.outcome = {
      kind: OUTCOME.knownNotCommitted,
      reason: NOT_COMMITTED.collisionSkipped
    }
    await writeFixture(storage, unmarked)
    await storage.setItem('review-finished:failing', {
      version: 1,
      jobId: 'failing'
    })
    await writeFixture(storage, checkpoint('passing'))
    const failing = new Proxy(storage, {
      get(object, key, receiver) {
        if (key !== 'getItem') return Reflect.get(object, key, receiver)
        return async (itemKey: string) => {
          if (itemKey === 'review-finished:failing')
            throw new Error('the store went away')
          return object.getItem(itemKey)
        }
      }
    })
    const remaining = await compactFinishedImports(failing)
    // The record that could not be judged stays listed; the one after it is compacted.
    expect(remaining).toEqual(['failing'])
    expect(await storage.hasItem('transfer:passing')).toBe(false)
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
      properties: {
        status: ExecutionStatus.Paused,
        mechanism: PlanMechanism.Bytes
      }
    })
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
