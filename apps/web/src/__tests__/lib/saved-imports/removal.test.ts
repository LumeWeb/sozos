import { expect, it } from 'vitest'

import {
  createTransferStorage,
  previewKey,
  readStoredCheckpoint
} from '@sozos/persist'
import {
  ExecutionStatus,
  ItemState,
  OUTCOME,
  NOT_COMMITTED
} from '@sozos/contracts'
import { browserJobLease } from '@sozos/transfer'
import { installTestLocks } from '@/__tests__/test-utils/locks'
import {
  cancelSavedImport,
  forgetSavedImport,
  listSavedImports,
  removeSavedImport
} from '@/lib/saved-imports'
import { previewStorage } from '@/lib/thumbnail-jobs'

/** Records every line this module writes, so a test reads the report a person would. */
import {
  checkpoint,
  imageCheckpoint,
  partlyFinished,
  previewOf,
  recording,
  unstarted,
  writeFixture
} from './fixtures'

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
      kind: OUTCOME.knownNotCommitted,
      reason: NOT_COMMITTED.sourceReadFailed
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

it('cancels a partly finished import with settled or unstarted previews, and refuses an uncertain one', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, partlyFinished('partial'))
    const child = previewOf(
      'partial',
      partlyFinished('partial'),
      'item-2',
      '64'
    )
    await writeFixture(previewStorage(storage), child)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      removal: { kind: 'cancel' }
    })
    await cancelSavedImport(storage, 'partial')
    expect(await storage.hasItem('transfer:partial')).toBe(false)
    expect(await storage.hasItem(previewKey(child.plan.id))).toBe(false)

    await writeFixture(storage, partlyFinished('partial'))
    const unstartedChild = previewOf(
      'partial',
      unstarted('child'),
      'item-2',
      '64'
    )
    await writeFixture(previewStorage(storage), unstartedChild)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      removal: { kind: 'cancel' }
    })
    await cancelSavedImport(storage, 'partial')
    expect(await storage.hasItem('transfer:partial')).toBe(false)
    expect(await storage.hasItem(previewKey(unstartedChild.plan.id))).toBe(
      false
    )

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
    await expect(cancelSavedImport(storage, 'partial')).rejects.toThrow(
      /preview/i
    )
    expect(await storage.hasItem('transfer:partial')).toBe(true)
    expect(await storage.hasItem(previewKey(uncertainChild.plan.id))).toBe(true)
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
    const child = previewOf('draft', checkpoint('draft'), 'item', '64')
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
    child.plan.items[0]!.outcome = { kind: OUTCOME.unknown }
    await writeFixture(previewStorage(storage), child)
    expect(
      (await listSavedImports(storage)).find((row) => row.id === 'draft')
        ?.removal.kind
    ).toBe('none')
    await expect(cancelSavedImport(storage, 'draft')).rejects.toThrow()
    await storage.removeItem(previewKey(child.plan.id))
    draft.plan.items[0]!.state = ItemState.Failed
    draft.plan.items[0]!.outcome = { kind: OUTCOME.unknown }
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

it('removes what a record left behind when its header has already gone', async () => {
  const storage = await createTransferStorage('test')
  const restore = installTestLocks()
  try {
    // A removal that stopped after the header: what is left names a job with no
    // record, so no row lists it and no other route can clear it.
    await storage.setItem('transfer-plan:job_a', checkpoint('job_a').plan)
    await storage.setItem('transfer-item:job_a:00000000', {
      state: ItemState.Pending
    })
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
      kind: OUTCOME.knownNotCommitted,
      reason: NOT_COMMITTED.collisionSkipped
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
    const original = imageCheckpoint('photos')
    await writeFixture(storage, original)
    await storage.setItem('preview-consent:photos', { version: 1 })
    /* oxlint-disable no-await-in-loop -- each size is its own record, and the test reads them in the order it wrote them */
    for (const size of [64, 512])
      await writeFixture(
        previewStorage(storage),
        previewOf('photos', original, 'item', String(size))
      )
    /* oxlint-enable no-await-in-loop */
    expect((await listSavedImports(storage))[0]).toMatchObject({
      progress: 'complete',
      removal: { kind: 'forget' },
      canResume: false
    })
    await forgetSavedImport(storage, 'photos')
    expect(await storage.hasItem('transfer:photos')).toBe(false)
    expect(
      await storage.hasItem('preview:transfer:preview:photos:item:64')
    ).toBe(false)
    expect(
      await storage.hasItem('preview:transfer:preview:photos:item:512')
    ).toBe(false)
    expect(await storage.hasItem('preview-consent:photos')).toBe(false)

    await writeFixture(storage, original)
    await storage.setItem('preview-consent:photos', { version: 1 })
    await writeFixture(
      previewStorage(storage),
      previewOf('photos', original, 'item', '64')
    )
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
    expect(
      await storage.hasItem('preview:transfer:preview:photos:item:64')
    ).toBe(true)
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
    const child = previewOf('done', checkpoint('done'), 'item', '64')
    child.status = ExecutionStatus.NeedsReconciliation
    child.progress.completedCount = 0
    child.progress.failedCount = 1
    child.progress.unknownCount = 1
    child.progress.bytesTransferred = 0
    child.lastCompletedIndex = -1
    child.plan.items[0]!.state = ItemState.Failed
    child.plan.items[0]!.outcome = { kind: OUTCOME.unknown }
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
      (await readStoredCheckpoint(previewStorage(storage), child.plan.id))!.plan
        .items
    ).toEqual(child.plan.items)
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
    uncertain.plan.items[0]!.outcome = { kind: OUTCOME.unknown }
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
    ).toEqual({ kind: OUTCOME.unknown })
    expect(await storage.getItem('transfer:broken')).toEqual({ corrupt: true })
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
    const child = previewOf('photos', original)
    await writeFixture(previewStorage(storage), child)
    expect((await listSavedImports(storage))[0]).toMatchObject({
      removal: { kind: 'forget' }
    })
    await forgetSavedImport(storage, 'photos')
    expect(await storage.hasItem('transfer:photos')).toBe(false)
    // A preview this import wrote is part of what it leaves behind.
    expect(await storage.hasItem(previewKey(child.plan.id))).toBe(false)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('forgets a finished import whose neighbour’s preview journal will not read', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('photos'))
    // Evidence written for another import can say nothing about this one, so a
    // journal that will not read must not hold every record in the browser.
    await storage.setItem('preview:transfer:preview:elsewhere', {
      corrupt: true
    })
    await expect(forgetSavedImport(storage, 'photos')).resolves.toBeUndefined()
    expect(await storage.hasItem('transfer:photos')).toBe(false)
    // The journal that would not read is not this record's, so it stays where it is.
    expect(await storage.getItem('preview:transfer:preview:elsewhere')).toEqual(
      { corrupt: true }
    )
  } finally {
    restore()
    await storage.dispose()
  }
})

it('refuses to forget while its own preview journal will not read', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('photos'))
    await storage.setItem('preview:transfer:preview:photos', { corrupt: true })
    // A journal that will not read cannot prove it holds no unresolved write.
    await expect(forgetSavedImport(storage, 'photos')).rejects.toThrow(
      /different version/i
    )
    expect(await storage.hasItem('transfer:photos')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('discards the preview journals a record leaves with the rest of it', async () => {
  const storage = await createTransferStorage('test')
  const restore = installTestLocks()
  try {
    await storage.setItem('transfer-plan:job_a', checkpoint('job_a').plan)
    await storage.setItem('preview:transfer:preview:job_a', { corrupt: true })
    await storage.setItem('preview:transfer:preview:job_b', { corrupt: true })

    // A journal nothing can reach again would be read on every listing and every
    // pass, so the route that removes the record removes what it wrote beside it.
    await expect(
      removeSavedImport(storage, 'job_a', 'discard')
    ).resolves.toBeUndefined()
    expect(await storage.hasItem('preview:transfer:preview:job_a')).toBe(false)
    expect(await storage.hasItem('preview:transfer:preview:job_b')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('refuses to cancel while its own preview journal will not read', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, partlyFinished('partial'))
    // A preview that will not read cannot prove it holds no unresolved write, so
    // cancelling would remove the only record of what it might still be writing.
    await storage.setItem('preview:transfer:preview:partial', { corrupt: true })
    await expect(cancelSavedImport(storage, 'partial')).rejects.toThrow(
      /different version/i
    )
    expect(await storage.hasItem('transfer:partial')).toBe(true)
    expect(await storage.hasItem('preview:transfer:preview:partial')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('leaves a record whose id begins with this one’s id untouched', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    // `job_1x` is not `job_1`: a key compared without the segment boundary would
    // let one record claim, and delete, another record's evidence.
    await writeFixture(storage, checkpoint('job_1'))
    await writeFixture(storage, checkpoint('job_1x'))
    const neighbour = previewOf('job_1x', checkpoint('job_1x'))
    await writeFixture(previewStorage(storage), neighbour)
    await forgetSavedImport(storage, 'job_1')
    expect(await storage.hasItem('transfer:job_1')).toBe(false)
    expect(await storage.hasItem('transfer:job_1x')).toBe(true)
    expect(await storage.hasItem(previewKey(neighbour.plan.id))).toBe(true)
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
