import { getLogger } from '@logtape/logtape'
import type { Storage } from 'unstorage'
import {
  ExecutionStatus,
  ItemState,
  messageOf,
  type ByteTransferPlan,
  type TransferCheckpoint,
  NOT_COMMITTED
} from '@sozos/contracts'
import {
  headerKey,
  isFinishedReview,
  itemPrefix,
  planKey,
  readStoredCheckpoint,
  recordConfirmedCopies,
  removeStoredCheckpoint,
  type ConfirmedCopy
} from '@sozos/persist'
import { browserJobLease, itemOutcome } from '@sozos/transfer'
import {
  PreviewStatus,
  previewStorage,
  readPreviewStates
} from './thumbnail-jobs'

/**
 * What this browser holds, and what it did with it.
 *
 * A saved import is the only thing on the screen that a person cannot see, and a
 * record that will not read or will not clear leaves no trace anywhere else. These
 * records therefore name the id and say which of the five removal routes ran, so a
 * report can tell a record that was cancelled from one that was compacted behind a
 * person's back.
 */
const log = getLogger(['sozos', 'persist'])

export type SavedImportRow = {
  id: string
  savedAt: number | null
  status:
    | 'completed'
    | 'unfinished'
    | 'previews-pending'
    | 'needs-checking'
    | 'unreadable'
    | 'unreadable-previews'
    /** A record this screen can read and cannot resume, so it is described as that. */
    | 'unsupported'
    /** The same record with items the destination may not have taken yet. */
    | 'unsupported-unfinished'
  source: string | null
  fileCount: number | null
  confirmed: number
  canForget: boolean
  canCancel: boolean
  canResume: boolean
  /** True only for a record this browser cannot parse, which it can remove. */
  canDiscard: boolean
  /** Why the record could not be read, so the row can say it. */
  unreadableReason: string | null
  /** Why cancelling is refused, so the row can name the real blocker. */
  cancelBlock:
    'unresolved-file' | 'preview-checking' | 'unreadable-preview' | null
}

/**
 * What the app makes of one stored record, answered once.
 *
 * The list and the removal route both ask this, so a record the list calls
 * unreadable is a record the removal route removes. A record that reads but holds a
 * plan the app cannot act on is unreadable here too: the other mechanism copies
 * objects by reference, which is a different record's business.
 */
/** What a listed id turned out to be. */
type SavedImportRead =
  | {
      kind: 'record'
      checkpoint: TransferCheckpoint & { plan: ByteTransferPlan }
    }
  /** The id came from a key the caller could still see, and the record has gone. */
  | { kind: 'gone' }
  /** A record this screen can read and cannot resume, named by what it holds. */
  | {
      kind: 'unresumable'
      mechanism: string
      checkpoint: TransferCheckpoint
    }

async function readSavedImport(
  storage: Storage,
  id: string
): Promise<SavedImportRead> {
  const checkpoint = await readStoredCheckpoint(storage, id)
  if (!checkpoint) return { kind: 'gone' }
  const plan = checkpoint.plan
  // The other mechanism points at objects the destination already holds. The
  // record reads, so it is described as what it is rather than as data the app
  // failed to parse, and the answer says which mechanism so a report can too.
  if (plan.mechanism !== 'bytes')
    return { kind: 'unresumable', mechanism: plan.mechanism, checkpoint }
  return { kind: 'record', checkpoint: { ...checkpoint, plan } }
}

async function terminal(
  storage: Storage,
  checkpoint: TransferCheckpoint
): Promise<boolean> {
  // Asked of any record: a copy this screen cannot resume is still finished or
  // unfinished, and a finished one is a record every pass may compact.
  return (
    (checkpoint.status === ExecutionStatus.Completed ||
      (await isFinishedReview(storage, checkpoint))) &&
    checkpoint.plan.items.every(
      (item) =>
        (item.state === ItemState.Completed &&
          itemOutcome(item) === 'committed') ||
        (item.state === ItemState.Skipped &&
          item.outcome?.kind === 'known-not-committed' &&
          item.outcome.reason === NOT_COMMITTED.collisionSkipped &&
          !item.attemptId)
    )
  )
}

type Item = TransferCheckpoint['plan']['items'][number]

/**
 * Proof that this file needs no further checking. A recorded outcome settles a
 * file either way: the destination confirmed the write or confirmed it did not
 * land. A file with no outcome is settled only when it never recorded an
 * attempt, since the coordinator persists the attempt id first.
 */
function settled(item: Item): boolean {
  if (item.outcome?.kind === 'committed') return true
  // The saved format only records this outcome without an object id, receipt or
  // acknowledged removal, so it states that the write did not land.
  if (item.outcome?.kind === 'known-not-committed') return true
  return (
    !item.attemptId &&
    !item.objectId &&
    !item.receipt &&
    !item.acknowledgedObjectIds?.length &&
    item.retryCount === 0 &&
    (item.state === ItemState.Pending || item.state === ItemState.Skipped)
  )
}

/**
 * Cancelling deletes the local journal, so it needs proof that no unfinished file
 * is unresolved. Requiring the whole job to be untouched would keep a partly
 * finished import forever, because its finished files only carry resume and
 * change hints. A held job lease rules out a live writer in another tab.
 */
function nothingUnresolved(checkpoint: TransferCheckpoint): boolean {
  return (
    checkpoint.plan.mechanism === 'bytes' &&
    checkpoint.plan.items.every(settled)
  )
}

/**
 * Every root a preview record for this plan may carry.
 *
 * The current commit covers the import and is named by the plan; two older shapes
 * named one item, and one size. All three are read, because a preview written by an
 * older build is still a preview this record owns.
 */
function previewRoots(checkpoint: TransferCheckpoint): Set<string> {
  const id = checkpoint.plan.id
  return new Set([
    `preview:${id}`,
    ...checkpoint.plan.items.flatMap((item) => [
      `preview:${id}:${item.id}`,
      ...[64, 512].map((size) => `preview:${id}:${item.id}:${size}`)
    ])
  ])
}

/** What a stored record's row says: finished, or why it is not. */
function savedStatus(
  done: boolean,
  someUnknown: boolean
): SavedImportRow['status'] {
  if (done) return 'completed'
  return someUnknown ? 'needs-checking' : 'unfinished'
}

/**
 * The preview records each row is described against, read once per listing.
 *
 * The keys of the preview journal are read by the caller and handed in, so a store
 * that cannot name its keys fails before a row exists rather than leaving every row
 * reading an empty journal as though nothing had ever been previewed.
 */
function previewEvidence(storage: Storage, previewKeys: readonly string[]) {
  let records: TransferCheckpoint[] | undefined
  let unreadable = false
  return {
    unreadable: () => unreadable,
    async linked(checkpoint: TransferCheckpoint) {
      if (!records) {
        // Filled as one answer: a read that fails part-way leaves nothing cached,
        // so the next row asks again instead of reading an empty journal as none.
        const read: TransferCheckpoint[] = []
        const separate = previewStorage(storage)
        /* oxlint-disable no-await-in-loop -- one store read per key: the rows are built from each answer in turn */
        for (const key of previewKeys) {
          const childId = key.slice('preview:transfer:'.length)
          try {
            const child = await readStoredCheckpoint(separate, childId)
            if (child) read.push(child)
          } catch (error) {
            log.warning(
              'preview evidence for a saved import cannot be read: {id}: {message}',
              { id: childId, message: messageOf(error) }
            )
            unreadable = true
          }
        }
        /* oxlint-enable no-await-in-loop */
        records = read
      }
      const roots = previewRoots(checkpoint)
      return records.filter((child) => roots.has(child.plan.source.root))
    }
  }
}

/**
 * The row for a record this screen reads and cannot resume.
 *
 * It holds objects rather than files, so there is nothing to resume; removal is the
 * only route and it cannot be refused, because the record proves nothing about a copy
 * this screen would run. Whether it is finished decides what the row says the removal
 * would cost: an unfinished one is the only list of the objects still to pin.
 */
function unresumableRow(id: string, finished: boolean): SavedImportRow {
  return {
    id,
    savedAt: null,
    status: finished ? 'unsupported' : 'unsupported-unfinished',
    source: null,
    fileCount: null,
    confirmed: 0,
    canForget: false,
    canCancel: false,
    cancelBlock: null,
    canResume: false,
    canDiscard: true,
    unreadableReason: null
  }
}

/**
 * A record no row could be built for.
 *
 * Only a record that cannot be read is offered for removal. A record that reads and
 * could not be described is still the proof of whatever it holds, and removing it
 * would throw that away over a read that failed once.
 */
function unreadableRow(
  id: string,
  reason: string,
  canDiscard: boolean
): SavedImportRow {
  return {
    id,
    savedAt: null,
    status: 'unreadable',
    source: null,
    fileCount: null,
    confirmed: 0,
    canForget: false,
    canCancel: false,
    cancelBlock: null,
    canResume: false,
    canDiscard,
    unreadableReason: reason
  }
}

/**
 * What the app makes of one stored record: the row, or the reason it has none.
 *
 * This never throws, and a row that says the record is unreadable is a row the
 * removal route removes, so the list and the press answer the same question. The
 * read and everything the row needs after it are separate failures: only the read
 * decides whether the record is one this app can act on.
 */
async function describeSavedImport(
  storage: Storage,
  id: string,
  evidence: ReturnType<typeof previewEvidence>
): Promise<SavedImportRow | null> {
  const linkedPreviews = (checkpoint: TransferCheckpoint) =>
    evidence.linked(checkpoint)
  let checkpoint: TransferCheckpoint & { plan: ByteTransferPlan }
  try {
    const read = await readSavedImport(storage, id)
    if (read.kind === 'gone') {
      log.debug('saved import {id} left before it could be described', { id })
      return null
    }
    if (read.kind === 'unresumable') {
      // Whether the copy finished decides what the row may promise: an unfinished
      // one is the only list of the objects the destination has yet to take. A check
      // that cannot answer narrows the claim rather than widens what may be removed,
      // so the record is described as unfinished and no read failure reaches the row.
      let finished = false
      try {
        finished = await terminal(storage, read.checkpoint)
      } catch (error) {
        log.warning(
          'saved import {id} could not say whether it finished: {message}',
          { id, message: messageOf(error) }
        )
      }
      log.debug(
        'saved import {id} holds a {mechanism} copy, which cannot be resumed here',
        { id, mechanism: read.mechanism, finished }
      )
      return unresumableRow(id, finished)
    }
    checkpoint = read.checkpoint
  } catch (error) {
    log.warning('saved import {id} cannot be read: {message}', {
      id,
      message: messageOf(error)
    })
    // Naming the reason makes an unreadable record actionable: it distinguishes a
    // record from an older format from one whose data the app wrongly refuses.
    return unreadableRow(id, messageOf(error), true)
  }
  try {
    const done = await terminal(storage, checkpoint)
    let status: SavedImportRow['status'] = savedStatus(
      done,
      checkpoint.plan.items.some((item) => itemOutcome(item) === 'unknown')
    )
    const previewConsent =
      done && (await storage.hasItem(`preview-consent:${id}`))
    const children = await linkedPreviews(checkpoint)
    let canCancel = !done
    let cancelBlock: SavedImportRow['cancelBlock'] = null
    if (canCancel && !nothingUnresolved(checkpoint)) {
      canCancel = false
      cancelBlock = 'unresolved-file'
    }
    if (canCancel) {
      const unsafe = await Promise.all(
        children.map(
          async (child) =>
            (await terminal(storage, child)) || nothingUnresolved(child)
        )
      )
      if (evidence.unreadable()) {
        canCancel = false
        cancelBlock = 'unreadable-preview'
      } else if (unsafe.some((safe) => !safe)) {
        canCancel = false
        cancelBlock = 'preview-checking'
      }
    }
    if (done) {
      if (evidence.unreadable()) status = 'unreadable-previews'
      else if (
        (
          await Promise.all(children.map((child) => terminal(storage, child)))
        ).some((safe) => !safe)
      ) {
        status = children.some((child) =>
          child.plan.items.some(
            (item) =>
              itemOutcome(item) === 'unknown' ||
              item.state === ItemState.InProgress
          )
        )
          ? 'needs-checking'
          : 'unreadable-previews'
      }
    }
    if (status === ExecutionStatus.Completed && previewConsent) {
      try {
        const previews = await readPreviewStates(storage, checkpoint.plan)
        const values = Object.values(previews).flatMap((sizes) =>
          Object.values(sizes)
        )
        if (values.includes(PreviewStatus.NeedsChecking))
          status = 'needs-checking'
        else if (values.includes(PreviewStatus.Waiting))
          status = 'previews-pending'
      } catch (error) {
        log.warning(
          'previews for saved import {id} cannot be read: {message}',
          {
            id,
            message: messageOf(error)
          }
        )
        status = 'unreadable-previews'
      }
    }
    return {
      id,
      savedAt: checkpoint.savedAt,
      status,
      source: checkpoint.plan.source.adapter,
      fileCount: checkpoint.plan.items.length,
      confirmed: checkpoint.plan.items.filter(
        (item) => itemOutcome(item) === 'committed'
      ).length,
      canForget: status === ExecutionStatus.Completed,
      canCancel,
      cancelBlock,
      canResume: !done
        ? status === 'unfinished' || status === 'needs-checking'
        : previewConsent &&
          (status === 'previews-pending' || status === 'needs-checking'),
      canDiscard: false,
      unreadableReason: null
    }
  } catch (error) {
    // The record read, so what it holds is knowable; the row that describes it is
    // not. The list is read again on the next visit, so this is a state a reload
    // leaves, and removing the record would destroy what it holds over a read that
    // failed once.
    log.warning('saved import {id} cannot be described: {message}', {
      id,
      message: messageOf(error)
    })
    return unreadableRow(id, messageOf(error), false)
  }
}

export async function listSavedImports(
  storage: Storage
): Promise<SavedImportRow[]> {
  const allKeys = await storage.getKeys()
  const keys = allKeys.filter((key) => key.startsWith('transfer:'))
  const evidence = previewEvidence(
    storage,
    allKeys.filter((key) => key.startsWith('preview:transfer:'))
  )
  const rows: SavedImportRow[] = []
  /* oxlint-disable no-await-in-loop -- one saved import at a time: each row is several reads, and the list is built in key order */
  for (const key of keys) {
    const row = await describeSavedImport(
      storage,
      key.slice('transfer:'.length),
      evidence
    )
    // A record that left between the key list and its own read is not an import
    // this browser holds, so it gets no row.
    if (row) rows.push(row)
  }
  /* oxlint-enable no-await-in-loop */
  const unreadable = rows.filter((row) => row.status === 'unreadable').length
  const unsupported = rows.filter((row) =>
    row.status.startsWith('unsupported')
  ).length
  log.info(
    'read {records} saved import(s), {unreadable} of them unreadable and {unsupported} of another mechanism',
    { records: rows.length, unreadable, unsupported }
  )
  for (const row of rows)
    log.debug('saved import {id} is {status} with {files} file(s)', {
      id: row.id,
      status: row.status,
      files: row.fileCount ?? 0
    })
  return rows.sort(
    (a, b) => (b.savedAt ?? -1) - (a.savedAt ?? -1) || a.id.localeCompare(b.id)
  )
}

/**
 * Remove a record the app cannot act on.
 *
 * A record the list calls unreadable cannot prove it holds no unresolved write, so
 * it cannot be cancelled or forgotten through the normal routes, and a row that
 * refuses everything stays forever. This removes only the local record; it touches
 * neither Sia nor the source account. It refuses as soon as the record becomes one
 * the app can act on, so it cannot be used to skip the proof the other routes
 * need.
 */
export async function discardUnreadableImport(
  storage: Storage,
  id: string
): Promise<void> {
  if (!id) throw new Error('Choose a saved import to remove')
  await browserJobLease.withExclusive(id, async (held) => {
    // The list and the press ask one question, so the answer the person saw is the
    // answer the press acts on.
    const row = await describeSavedImport(
      storage,
      id,
      previewEvidence(
        storage,
        (await storage.getKeys()).filter((key) =>
          key.startsWith('preview:transfer:')
        )
      )
    )
    if (row) {
      if (!row.canDiscard)
        throw new Error(
          row.unreadableReason
            ? 'This record could not be described. Reload the saved imports and try again'
            : 'This record can be read. Cancel it or forget it instead of removing it unread'
        )
    } else
      // There is no row to refuse, and the keys the record left are still this
      // job's. A removal that stopped after the header leaves a file list, item
      // records and a consent that no other route can reach, and a consent left
      // behind still reads as one that was given.
      log.debug('discarding what {id} left: its record has already gone', {
        id
      })
    held.assertHeld()
    const prefix = itemPrefix(id)
    /* oxlint-disable no-await-in-loop -- one store read per key: the rows are built from each answer in turn */
    for (const key of await storage.getKeys()) {
      if (
        key === headerKey(id) ||
        key === planKey(id) ||
        key.startsWith(prefix) ||
        key === `preview-consent:${id}` ||
        key === `review-finished:${id}` ||
        key.startsWith(`preview-unavailable:${id}:`)
      )
        await storage.removeItem(key)
    }
    /* oxlint-enable no-await-in-loop */
  })
}

type Removable =
  { ok: true; children: string[] } | { ok: false; reason: string }

/**
 * What still stops this record from leaving the browser: unsettled previews, or
 * preview evidence it cannot read. One definition, used both when a person asks
 * to forget a record and when a finished import is compacted, so a background
 * pass can never be more permissive than the person.
 */
async function removable(
  storage: Storage,
  checkpoint: TransferCheckpoint
): Promise<Removable> {
  const roots = previewRoots(checkpoint)
  const separate = previewStorage(storage)
  const children: string[] = []
  /* oxlint-disable no-await-in-loop -- one saved import at a time: each row is several reads, and the list is built in key order */
  for (const key of (await storage.getKeys()).filter((entry) =>
    entry.startsWith('preview:transfer:')
  )) {
    const childId = key.slice('preview:transfer:'.length)
    let child: TransferCheckpoint | null
    try {
      child = await readStoredCheckpoint(separate, childId)
    } catch (error) {
      // Evidence that cannot be read cannot prove it holds no unresolved write.
      return {
        ok: false,
        reason: messageOf(error)
      }
    }
    if (!child || !roots.has(child.plan.source.root)) continue
    if (!(await terminal(storage, child)))
      return {
        ok: false,
        reason:
          'A preview is unfinished or may have arrived. Check it before forgetting this import'
      }
    children.push(childId)
  }
  /* oxlint-enable no-await-in-loop */
  if (
    checkpoint.plan.mechanism === 'bytes' &&
    (await storage.hasItem(`preview-consent:${checkpoint.jobId}`))
  ) {
    const previews = await readPreviewStates(storage, checkpoint.plan)
    if (
      Object.values(previews).some((sizes) =>
        Object.values(sizes).some(
          (state) => state === 'waiting' || state === 'needs-checking'
        )
      )
    )
      return {
        ok: false,
        reason:
          'Some image previews still need checking before forgetting this import'
      }
  }
  return { ok: true, children }
}

/**
 * Remove a record's journal and its linked local evidence. The parent goes first: if
 * cleanup is interrupted, the remaining derivatives are orphaned evidence.
 */
async function removeJournal(
  storage: Storage,
  checkpoint: TransferCheckpoint,
  children: readonly string[]
): Promise<void> {
  const id = checkpoint.jobId
  const separate = previewStorage(storage)
  await removeStoredCheckpoint(storage, id)
  /* oxlint-disable no-await-in-loop -- one preview read per child, so an unreadable one is marked */
  for (const childId of children)
    await removeStoredCheckpoint(separate, childId)
  /* oxlint-enable no-await-in-loop */
  /* oxlint-disable no-await-in-loop -- one preview read per item, so an unreadable one is marked */
  for (const item of checkpoint.plan.items)
    await storage.removeItem(`preview-unavailable:${id}:${item.id}`)
  /* oxlint-enable no-await-in-loop */
  await storage.removeItem(`preview-consent:${id}`)
  await storage.removeItem(`review-finished:${id}`)
}

/** Cancel only work whose journal proves no unfinished file was ever written. */
export async function cancelSavedImport(
  storage: Storage,
  id: string
): Promise<void> {
  if (!id) throw new Error('Choose a saved import to cancel')
  await browserJobLease.withExclusive(id, async (held) => {
    const checkpoint = await readStoredCheckpoint(storage, id)
    if (!checkpoint || !nothingUnresolved(checkpoint))
      throw new Error(
        'A file in this import may have been written. Keep it to check the outcome before removing it'
      )
    if (await terminal(storage, checkpoint))
      throw new Error(
        'This import already finished. Forget the local record instead of cancelling it'
      )
    const roots = previewRoots(checkpoint)
    const separate = previewStorage(storage)
    const children: string[] = []
    /* oxlint-disable no-await-in-loop -- one saved import at a time: each row is several reads, and the list is built in key order */
    for (const key of (await storage.getKeys()).filter((entry) =>
      entry.startsWith('preview:transfer:')
    )) {
      const childId = key.slice('preview:transfer:'.length)
      const child = await readStoredCheckpoint(separate, childId)
      if (!child || !roots.has(child.plan.source.root)) continue
      if (!(await terminal(storage, child)) && !nothingUnresolved(child))
        throw new Error(
          'This import has preview records that still need checking. Keep it to check the results before removing it'
        )
      children.push(childId)
    }
    /* oxlint-enable no-await-in-loop */
    held.assertHeld()
    await removeJournal(storage, checkpoint, children)
  })
}

/** Only terminal browser records can be forgotten. Neither remote account is touched. */
export async function forgetSavedImport(
  storage: Storage,
  id: string
): Promise<void> {
  if (!id) throw new Error('Choose a saved import to forget')
  await browserJobLease.withExclusive(id, async (held) => {
    // Re-read under the same per-job lock as writes. List state does not authorize deletion.
    const checkpoint = await readStoredCheckpoint(storage, id)
    if (!checkpoint || !(await terminal(storage, checkpoint)))
      throw new Error(
        'This saved import still needs checking or has files to import'
      )
    const check = await removable(storage, checkpoint)
    if (!check.ok) throw new Error(check.reason)
    held.assertHeld()
    await removeJournal(storage, checkpoint, check.children)
  })
}

/** The confirmation a finished import leaves behind once its journal is gone. */
function confirmations(
  checkpoint: TransferCheckpoint,
  confirmedAt: number
): ConfirmedCopy[] {
  return checkpoint.plan.items.flatMap((item) => {
    if (item.selection.kind !== 'file' || item.outcome?.kind !== 'committed')
      return []
    const file = item.selection.file
    return [
      {
        fileId: file.id,
        path: file.path,
        size: file.size,
        modifiedTime: file.modifiedTime,
        revision: file.revision ?? null,
        converted: !!file.converted,
        confirmedAt
      }
    ]
  })
}

/**
 * The last compaction pass in this page.
 *
 * React mounts an effect twice and a refresh can land during startup, so two
 * passes routinely start together. They must not race: the second would find the
 * records the first is deleting and publish them as still here, and the screen
 * would advertise an import that has already gone. Passes therefore queue.
 */
let lastPass: Promise<unknown> = Promise.resolve()

/**
 * Compact every finished import into the confirmations it earned, then remove
 * the journal. Returns the ids that are still records afterwards, which is the
 * only list a caller may publish.
 *
 * Compaction forgets and keeps the confirmations: it runs the same proof a person's
 * forget must pass, so a background pass discards no record that could still be
 * checked. Confirmations are written before anything is deleted, so
 * an interrupted pass leaves the record in place and simply runs again. A job
 * another pass or tab holds is not reported back as remaining: whoever holds the
 * lock is already deciding its fate, and listing it again would tell a person
 * about a record that is about to disappear.
 */
export function compactFinishedImports(storage: Storage): Promise<string[]> {
  const pass = lastPass.then(
    () => runPass(storage),
    () => runPass(storage)
  )
  lastPass = pass.catch(() => {})
  return pass
}

async function runPass(storage: Storage): Promise<string[]> {
  const remaining: string[] = []
  let cleared = 0
  let deferred = 0
  let failed = 0
  const keys = (await storage.getKeys()).filter((key) =>
    key.startsWith('transfer:')
  )
  /* oxlint-disable no-await-in-loop -- one job at a time: each is re-read and deleted under its own lock */
  for (const key of keys) {
    const id = key.slice('transfer:'.length)
    let seen: TransferCheckpoint | null
    try {
      seen = await readStoredCheckpoint(storage, id)
    } catch (error) {
      // An unreadable record is not finished, and cannot prove that it is.
      log.debug('compaction keeps {id}: it cannot be read: {message}', {
        id,
        message: messageOf(error)
      })
      remaining.push(id)
      continue
    }
    if (!seen) {
      // Another tab's removal landed between the keys this pass listed and the
      // record it judged. The record is gone, so publishing it would tell a person
      // about an import that has already left the browser.
      log.debug('compaction found {id} gone before it judged it', { id })
      continue
    }
    if (!(await terminal(storage, seen))) {
      log.debug('compaction keeps {id}: it is not a finished copy', {
        id,
        status: seen.status,
        mechanism: seen.plan.mechanism
      })
      remaining.push(id)
      continue
    }
    let removed = false
    let entered = false
    try {
      await browserJobLease.withExclusive(id, async (held) => {
        entered = true
        // Re-read under the same per-job lock as writes: the record this pass saw may
        // be stale, and list state does not authorize deletion.
        const checkpoint = await readStoredCheckpoint(storage, id)
        if (!checkpoint || !(await terminal(storage, checkpoint))) return
        const check = await removable(storage, checkpoint)
        if (!check.ok) {
          log.debug('compaction keeps {id}: {reason}', {
            id,
            reason: check.reason
          })
          return
        }
        held.assertHeld()
        const copies = confirmations(checkpoint, checkpoint.savedAt)
        // Nothing was written, so there is nothing to remember: the record is removed,
        // with no empty ledger left behind.
        if (copies.length)
          await recordConfirmedCopies(storage, {
            source: checkpoint.plan.source,
            destination: checkpoint.plan.destination,
            copies
          })
        held.assertHeld()
        await removeJournal(storage, checkpoint, check.children)
        removed = true
        cleared += 1
      })
    } catch (error) {
      if (!entered) {
        // The lock was not taken, so this pass never judged the record: a live
        // writer or another tab's cleanup is deciding its fate, and no Web Locks at
        // all means nothing can. It stays out of `remaining` for that reason, and it
        // is counted here or the summary reads as though it never existed.
        deferred += 1
        log.debug('compaction left {id} for another pass: {message}', {
          id,
          message: messageOf(error)
        })
        continue
      }
      // The body ran, so the failure is this pass's own. Re-reading the record says
      // whether it is still here to list: `removeJournal` drops the parent key first,
      // so a failure part-way through leaves the record going rather than staying.
      failed += 1
      log.warning('compaction could not finish {id}: {message}', {
        id,
        message: messageOf(error)
      })
      try {
        if (await storage.hasItem(headerKey(id))) remaining.push(id)
      } catch {
        // A store that just failed a removal can fail a read too. The record is not
        // this pass's to drop from the list, and one failed read is no reason to end
        // the pass and lose every record after it.
        remaining.push(id)
      }
      continue
    }
    if (!removed) remaining.push(id)
  }
  /* oxlint-enable no-await-in-loop */
  log.info(
    'compaction removed {cleared} record(s), kept {kept}, deferred {deferred}, and failed on {failed}',
    { cleared, kept: remaining.length, deferred, failed }
  )
  return remaining
}

/** Which removal a row asked for, applied under the lease that owns it. */
export async function removeSavedImport(
  storage: Storage,
  id: string,
  action: 'cancel' | 'discard' | 'forget'
): Promise<void> {
  // Every removal in the app arrives here, so this is where a record leaving the
  // browser is written down once, with the route that took it.
  const doing = {
    cancel: 'cancelling',
    discard: 'discarding',
    forget: 'forgetting'
  }[action]
  try {
    switch (action) {
      case 'cancel':
        await cancelSavedImport(storage, id)
        break
      case 'discard':
        await discardUnreadableImport(storage, id)
        break
      case 'forget':
        await forgetSavedImport(storage, id)
        break
    }
  } catch (error) {
    log.warning('kept saved import {id}: {doing} was refused: {message}', {
      id,
      doing,
      message: messageOf(error)
    })
    throw error
  }
  log.info('removed saved import {id} by {doing}', { id, doing })
}
