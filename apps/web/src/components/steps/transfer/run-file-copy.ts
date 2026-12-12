import { ItemState, NOT_COMMITTED, OUTCOME } from '@sozos/contracts'
import type { FileTransferItem } from '@sozos/contracts'
import type { itemOutcome } from '@sozos/transfer'
import { formatBytes } from '@/lib/utils'
import {
  PreviewStatus,
  type PreviewSize,
  type PreviewStates
} from '@/lib/thumbnail-jobs'
import { cellScaleNote } from './parts-field'

/**
 * Everything one file row says, in the words it says it in.
 *
 * A row's answer is a decision over three facts: the outcome as observed, the
 * conflict the person already answered, and whether a pause was asked for. The
 * sentences are a table and `fileLabel` picks one, in the order the answers
 * outrank each other.
 */

export type TransferOutcome = ReturnType<typeof itemOutcome>

/** The conflict the person already answered, which changes what a receipt says. */
type ConflictAction = NonNullable<
  FileTransferItem['selection']['conflict']
>['action']

/**
 * One sentence per thing a row can truthfully say.
 *
 * A confirmed copy says so once; an overwrite says what happened to the copy it
 * replaced only when the destination removed it, because saying "removed" after a
 * failed delete would name a removal that did not happen.
 */
export const FILE_ROW_COPY = {
  replaced: 'Replaced. The previous copy was removed.',
  replacedStillThere: 'Saved. The copy it replaces is still there.',
  overwriteUncertain:
    'Sozos can’t confirm whether the new copy arrived or the old one was removed. Check your Sia app before trying again.',
  versionConfirmed:
    'Sia confirmed another version. It may not be the one shown in your app.',
  committed: 'Sia confirmed this copy.',
  mayHaveArrived: 'May have arrived. Check your Sia app before trying again.',
  reviewAgain: 'Review this file again.',
  notWritten: 'Not written. Review before another attempt.',
  finishingThenPause: 'Finishing this copy, then the import pauses',
  importing: 'Import in progress',
  waiting: 'Waiting to import',
  unknownCheck: 'Check it in your Sia app',
  previews: 'Previews',
  readStarting: 'Starting to read from your drive',
  readSent: 'Read from your drive. Sending the block to Sia.'
} as const

/**
 * What this row says, given the outcome it was observed with.
 *
 * The order is the decision: an overwrite is a special case of a confirmed or
 * unconfirmed copy, and the plain outcome answers after those. A live write
 * arrives with no outcome, so the last two cases read state by state.
 */
export function fileLabel(
  item: FileTransferItem,
  outcome: TransferOutcome,
  pausing: boolean
): string {
  const conflict: ConflictAction | undefined = item.selection.conflict?.action
  if (outcome === OUTCOME.committed) {
    if (conflict === 'overwrite-current')
      return item.error
        ? FILE_ROW_COPY.replacedStillThere
        : FILE_ROW_COPY.replaced
    if (conflict === 'add-version') return FILE_ROW_COPY.versionConfirmed
    return FILE_ROW_COPY.committed
  }
  if (outcome === OUTCOME.unknown)
    return conflict === 'overwrite-current'
      ? FILE_ROW_COPY.overwriteUncertain
      : FILE_ROW_COPY.mayHaveArrived
  if (outcome === OUTCOME.knownNotCommitted) {
    const reason =
      item.outcome?.kind === OUTCOME.knownNotCommitted
        ? item.outcome.reason
        : undefined
    return reason === NOT_COMMITTED.freshReviewRequired
      ? FILE_ROW_COPY.reviewAgain
      : FILE_ROW_COPY.notWritten
  }
  if (item.state === ItemState.InProgress)
    return pausing ? FILE_ROW_COPY.finishingThenPause : FILE_ROW_COPY.importing
  return FILE_ROW_COPY.waiting
}

/** Where reading has got to, and what one cell of the tile stands for. */
export function blockCaption(note: string, totalParts: number): string {
  return [note, cellScaleNote(totalParts)].filter(Boolean).join(' · ')
}

/**
 * What the read bar is measuring, in words that do not claim more than it can.
 *
 * Reading can finish before the copy does: the block still has to be sent and
 * pinned, so a complete read names what happens next. A file larger than
 * one slab uploads while it is
 * still being read, so the block's parts are named underneath a read count that
 * has not stopped climbing.
 */
export function readCaption(
  read: { bytes: number | undefined; size: number; complete: boolean },
  sending: { parts: number; totalParts: number } | undefined
): string {
  if (read.bytes === undefined) return FILE_ROW_COPY.readStarting
  if (read.complete) return FILE_ROW_COPY.readSent
  const sent =
    sending && sending.parts > 0
      ? ` · ${sendingParts(sending.parts, sending.totalParts)}`
      : ''
  return `${formatBytes(read.bytes)} of ${formatBytes(read.size)} read from your drive${sent}`
}

/** "sending 3 of 40 parts": the same noun as the tile's own legend. */
export function sendingParts(parts: number, totalParts: number): string {
  return `sending ${parts} of ${totalParts} parts`
}

/**
 * The two widths, each with its own answer.
 *
 * A preview is a second, later write, so it confirms separately from the
 * original it was made from. An uncertain preview is a thing to check, not
 * a thing that failed.
 */
export const PREVIEW_STATE_COPY: Record<PreviewStatus, string> = {
  [PreviewStatus.Confirmed]: 'confirmed',
  [PreviewStatus.NeedsChecking]: 'may have arrived. Check the app',
  [PreviewStatus.Unavailable]: 'unavailable',
  [PreviewStatus.Waiting]: 'waiting'
}

export function previewLine(
  states: PreviewStates[string],
  sizes: readonly PreviewSize[]
): string {
  const each = sizes.map(
    (size) =>
      `${size}px ${PREVIEW_STATE_COPY[states[size] ?? PreviewStatus.Waiting]}`
  )
  return `${FILE_ROW_COPY.previews}: ${each.join(' · ')}`
}
