import { getLogger } from '@logtape/logtape'
import type { Storage } from 'unstorage'
import {
  ItemState,
  isSourceReadFailure,
  messageOf,
  type ByteTransferPlan,
  type TransferCheckpoint
} from '@sozos/contracts'
import { itemOutcome } from '@sozos/transfer'
import { previewConsentKey, RECORD_PREFIX, recordIdOf } from '@sozos/persist'
import { PreviewStatus, readPreviewStates } from '../thumbnail-jobs'
import {
  nothingUnresolved,
  readSavedImport,
  terminal,
  type SavedImportRead
} from './record'
import {
  lazyPreviewIndex,
  ownedPreviews,
  unreadablePreview,
  type PreviewIndexSource
} from './previews'

/** What this browser holds, and what it did with it. */
const log = getLogger(['sozos', 'persist'])

/**
 * Everything a row can be asked to do.
 *
 * The three removal routes and resuming are one closed set, so a route is spelled here
 * and nowhere else: the row's removal, the button, the dialogue and the log verb all
 * take their value from this object, and a table over it fails to compile when a route
 * is added and not handled.
 */
export const RemovalAction = {
  Cancel: 'cancel',
  Forget: 'forget',
  Discard: 'discard',
  Resume: 'resume'
} as const

export type RemovalAction = (typeof RemovalAction)[keyof typeof RemovalAction]

/** The routes that remove a record. */
export type Removal = Exclude<RemovalAction, typeof RemovalAction.Resume>

/** Why a row offers no removal at all, so the screen can say what is blocking it. */
export const NO_REMOVAL = {
  /** A file may have been written and its outcome is unresolved. */
  UnresolvedFile: 'unresolved-file',
  /** A file or preview result is unclear, so nothing may be discarded over it. */
  CheckResults: 'check-results',
  /** A preview is unfinished or may have arrived. */
  PreviewChecking: 'preview-checking',
  /** Preview evidence for this record could not be read. */
  UnreadablePreview: 'unreadable-preview',
  /** The record read, and the row describing it could not be built. */
  Undescribed: 'undescribed'
} as const

export type NoRemoval = (typeof NO_REMOVAL)[keyof typeof NO_REMOVAL]

/**
 * The one removal a row offers, or the reason it offers none.
 *
 * One answer rather than a flag per route: the list and the removal route read the
 * same field, so a route cannot be offered by the row and refused by the press.
 */
export type SavedImportRemoval =
  { kind: Removal } | { kind: 'none'; why: NoRemoval }

/** How far a copy got, which is what the row's heading reports. */
export const PROGRESS = {
  Complete: 'complete',
  Stopped: 'stopped',
  Unclear: 'unclear',
  PreviewsPending: 'previews-pending',
  PreviewsUnresolved: 'previews-unresolved'
} as const

export type SavedImportProgress = (typeof PROGRESS)[keyof typeof PROGRESS]

/** What a record holds, as the row reports it. */
export const HOLDS = {
  Files: 'files',
  Objects: 'objects'
} as const

export type Holds = (typeof HOLDS)[keyof typeof HOLDS]

/**
 * What this browser holds, as facts rather than as a name for their combination.
 *
 * `holds`, `progress`, `removal` and `canResume` vary independently, and each is
 * decided in one place while the row is built, so a row cannot carry a removal its
 * own facts refuse. `progress` is null only for a record whose plan could not be
 * read: there is no progress to report, and the row says that instead.
 */
export type SavedImportRow = {
  id: string
  savedAt: number | null
  source: string | null
  fileCount: number | null
  confirmed: number
  /** Files in the selection the source would not open. */
  unreadable: number
  /** Files this screen resumes, objects the destination keeps, or nothing readable. */
  holds: Holds | null
  progress: SavedImportProgress | null
  removal: SavedImportRemoval
  canResume: boolean
  /** Why the record could not be read, so the row can print it. */
  reason: string | null
}

/**
 * The row for a record this screen reads and cannot resume.
 *
 * It holds objects rather than files, so there is nothing to resume; removal is the
 * only route and it cannot be refused, because the record proves nothing about a copy
 * this screen would run. Whether the copy finished is the row's progress, which
 * decides what the removal says it would cost: an unfinished one is the only list of
 * the objects still to pin.
 */
function objectRow(id: string, finished: boolean): SavedImportRow {
  return {
    id,
    savedAt: null,
    source: null,
    fileCount: null,
    confirmed: 0,
    unreadable: 0,
    holds: HOLDS.Objects,
    progress: finished ? PROGRESS.Complete : PROGRESS.Stopped,
    removal: { kind: RemovalAction.Discard },
    canResume: false,
    reason: null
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
  removal: SavedImportRemoval
): SavedImportRow {
  return {
    id,
    savedAt: null,
    source: null,
    fileCount: null,
    confirmed: 0,
    unreadable: 0,
    holds: null,
    progress: null,
    removal,
    canResume: false,
    reason
  }
}

/**
 * How far a copy of files got, before the previews are asked about.
 *
 * A file whose outcome is unknown leaves the copy unclear rather than stopped: the
 * row must not offer a cancel over a result nobody can vouch for.
 */
function progressOf(
  checkpoint: TransferCheckpoint,
  done: boolean
): SavedImportProgress {
  if (done) return PROGRESS.Complete
  return checkpoint.plan.items.some((item) => itemOutcome(item) === 'unknown')
    ? PROGRESS.Unclear
    : PROGRESS.Stopped
}

/**
 * The row for a record this screen can resume, built from what it turned out to hold.
 *
 * Progress, the one removal and whether the record can be resumed are decided here,
 * next to the facts that decide them, so the row cannot say "finished" and offer a
 * cancel at the same time.
 */
async function fileRow(
  storage: Storage,
  checkpoint: TransferCheckpoint & { plan: ByteTransferPlan },
  previews: PreviewIndexSource
): Promise<SavedImportRow> {
  const id = checkpoint.jobId
  const done = await terminal(storage, checkpoint)
  let progress = progressOf(checkpoint, done)
  const previewConsent = done && (await storage.hasItem(previewConsentKey(id)))
  let canCancel = !done
  let why: NoRemoval = NO_REMOVAL.UnresolvedFile
  if (canCancel && !nothingUnresolved(checkpoint)) canCancel = false
  if (canCancel) {
    const index = await previews()
    const children = ownedPreviews(index, checkpoint)
    const unsafe = await Promise.all(
      children.map(
        async (child) =>
          (await terminal(storage, child.checkpoint)) ||
          nothingUnresolved(child.checkpoint)
      )
    )
    if (unreadablePreview(index, id) !== null) {
      canCancel = false
      why = NO_REMOVAL.UnreadablePreview
    } else if (unsafe.some((safe) => !safe)) {
      canCancel = false
      why = NO_REMOVAL.PreviewChecking
    }
  }
  if (done) {
    const index = await previews()
    const children = ownedPreviews(index, checkpoint)
    if (unreadablePreview(index, id) !== null)
      progress = PROGRESS.PreviewsUnresolved
    else if (
      (
        await Promise.all(
          children.map((child) => terminal(storage, child.checkpoint))
        )
      ).some((safe) => !safe)
    )
      progress = children.some((child) =>
        child.checkpoint.plan.items.some(
          (item) =>
            itemOutcome(item) === 'unknown' ||
            item.state === ItemState.InProgress
        )
      )
        ? PROGRESS.Unclear
        : PROGRESS.PreviewsUnresolved
  }
  if (progress === PROGRESS.Complete && previewConsent) {
    try {
      const states = await readPreviewStates(storage, checkpoint.plan)
      const values = Object.values(states).flatMap((sizes) =>
        Object.values(sizes)
      )
      if (values.includes(PreviewStatus.NeedsChecking))
        progress = PROGRESS.Unclear
      else if (values.includes(PreviewStatus.Waiting))
        progress = PROGRESS.PreviewsPending
    } catch (error) {
      log.warning('previews for saved import {id} cannot be read: {message}', {
        id,
        message: messageOf(error)
      })
      progress = PROGRESS.PreviewsUnresolved
    }
  }
  const judgement: Judgement = { done, canCancel, why, progress }
  return {
    id,
    savedAt: checkpoint.savedAt,
    source: checkpoint.plan.source.adapter,
    fileCount: checkpoint.plan.items.length,
    confirmed: checkpoint.plan.items.filter(
      (item) => itemOutcome(item) === 'committed'
    ).length,
    unreadable: checkpoint.plan.items.filter(isSourceReadFailure).length,
    holds: HOLDS.Files,
    progress,
    removal: removalFor(judgement),
    canResume: !done
      ? progress === PROGRESS.Stopped || progress === PROGRESS.Unclear
      : previewConsent &&
        (progress === PROGRESS.PreviewsPending ||
          progress === PROGRESS.Unclear),
    reason: null
  }
}

/** What the row decided about a copy, in the terms the removal decision needs. */
export interface Judgement {
  readonly done: boolean
  readonly canCancel: boolean
  readonly why: NoRemoval
  readonly progress: SavedImportProgress
}

/**
 * The removal a finished or stopped copy allows.
 *
 * A copy that finished is forgotten; one that stopped is cancelled only when its
 * journal proves no file was written; one whose results are unclear is held until
 * they are checked. Every other answer names the blocker the row states.
 */
function removalFor(state: Judgement): SavedImportRemoval {
  if (!state.done)
    return state.canCancel
      ? { kind: RemovalAction.Cancel }
      : { kind: 'none', why: state.why }
  // A copy whose previews still wait cannot be forgotten: the previews are the only
  // evidence of what it read, and they are not checked yet.
  if (state.progress === PROGRESS.Complete)
    return { kind: RemovalAction.Forget }
  return {
    kind: 'none',
    why:
      state.progress === PROGRESS.Unclear
        ? NO_REMOVAL.CheckResults
        : NO_REMOVAL.PreviewChecking
  }
}

/**
 * What the app makes of one stored record, answered once.
 *
 * The list and the removal route both ask this, so a record the list calls
 * unreadable is a record the removal route removes. A record that reads but holds a
 * plan the app cannot act on is unreadable here too: the other mechanism copies
 * objects by reference, which is a different record's business.
 */
/**
 * What the app makes of one stored record: the row, or nothing when it has left.
 *
 * This never throws. Reading the record, asking whether a record of another
 * mechanism finished, and describing a record that read are three separate steps
 * with three separate answers, so a failure in one cannot claim what another found:
 * only a record that could not be read is described as one this app cannot read.
 */
export async function describeSavedImport(
  storage: Storage,
  id: string,
  previews: PreviewIndexSource,
  keys?: readonly string[]
): Promise<SavedImportRow | null> {
  let read: SavedImportRead
  try {
    read = await readSavedImport(storage, id, keys)
  } catch (error) {
    log.warning('saved import {id} cannot be read: {message}', {
      id,
      message: messageOf(error)
    })
    // Naming the reason makes an unreadable record actionable: it distinguishes a
    // record from an older format from one whose data the app wrongly refuses.
    return unreadableRow(id, messageOf(error), {
      kind: RemovalAction.Discard
    })
  }
  if (read.kind === 'gone') {
    log.debug('saved import {id} left before it could be described', { id })
    return null
  }
  if (read.kind === 'unresumable') {
    // Whether the copy finished decides what the row may promise: an unfinished one
    // is the only list of the objects the destination has yet to take. A check that
    // cannot answer narrows the claim rather than widening what may be removed, so
    // the record is described as unfinished and no read failure reaches the row.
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
    return objectRow(id, finished)
  }
  try {
    return await fileRow(storage, read.checkpoint, previews)
  } catch (error) {
    // The record read, so what it holds is knowable; the row that describes it is
    // not. The list is read again on the next visit, so this is a state a reload
    // leaves, and removing the record would destroy what it holds over a read that
    // failed once.
    log.warning('saved import {id} cannot be described: {message}', {
      id,
      message: messageOf(error)
    })
    return unreadableRow(id, messageOf(error), {
      kind: 'none',
      why: NO_REMOVAL.Undescribed
    })
  }
}

export async function listSavedImports(
  storage: Storage
): Promise<SavedImportRow[]> {
  const allKeys = await storage.getKeys()
  const keys = allKeys.filter((key) => key.startsWith(RECORD_PREFIX))
  // One read for the whole listing, and only if a row needs it: the same answer for
  // every row means a second scan would be a second answer.
  const previews = lazyPreviewIndex(storage, allKeys)
  const rows: SavedImportRow[] = []
  /* oxlint-disable no-await-in-loop -- one saved import at a time: each row is several reads, and the list is built in key order */
  for (const key of keys) {
    const row = await describeSavedImport(
      storage,
      recordIdOf(key),
      previews,
      allKeys
    )
    // A record that left between the key list and its own read is not an import
    // this browser holds, so it gets no row.
    if (row) rows.push(row)
  }
  /* oxlint-enable no-await-in-loop */
  // Counted from the facts, so a new progress value cannot fall out of the report.
  const unreadable = rows.filter((row) => row.progress === null).length
  const unsupported = rows.filter((row) => row.holds === HOLDS.Objects).length
  log.info(
    'read {records} saved import(s), {unreadable} of them unreadable and {unsupported} of another mechanism',
    { records: rows.length, unreadable, unsupported }
  )
  for (const row of rows)
    log.debug('saved import {id} holds {holds} and reached {progress}', {
      id: row.id,
      holds: row.holds ?? 'nothing readable',
      progress: row.progress ?? 'no progress to report',
      files: row.fileCount ?? 0
    })
  return rows.sort(
    (a, b) => (b.savedAt ?? -1) - (a.savedAt ?? -1) || a.id.localeCompare(b.id)
  )
}
