import {
  HOLDS,
  PROGRESS,
  RemovalAction,
  type NoRemoval,
  type SavedImportProgress,
  type Removal,
  type SavedImportRemoval,
  type SavedImportRow
} from './row'

export { RemovalAction } from './row'
export type { Removal } from './row'

/**
 * What a saved import's row says, and what removing it would say.
 *
 * A row's explanation answers one question: what this record is holding on to. The
 * answer is read from the record's facts — what it holds, how far it got, and the one
 * removal it allows — so a sentence about a copy of stored objects cannot appear
 * under a record of files, and a removal the row offers cannot be described as one
 * it refuses.
 */

/** A record whose plan could not be read has no progress and no facts to state. */
const UNREADABLE_HEADING = 'A record Sozos can’t read'

/** The heading for each progress a copy of files can report. */
const FILES_HEADING: Record<SavedImportProgress, string> = {
  'previews-unresolved': 'Preview results need checking',
  unclear: 'A copy needs checking',
  'previews-pending': 'Image previews still waiting',
  stopped: 'Import stopped part-way',
  complete: 'Import complete'
}

/** The heading a record earns: what it is, not what state it is in. */
export function savedImportHeading(row: SavedImportRow): string {
  if (row.progress === null) return UNREADABLE_HEADING
  if (row.holds === HOLDS.Objects)
    return row.progress === PROGRESS.Complete
      ? 'A record Sozos can’t resume'
      : 'A copy of stored objects stopped part-way'
  // A finished review that confirmed nothing leaves the import incomplete; a record
  // that lists no files at all never had anything to confirm.
  if (
    row.progress === PROGRESS.Complete &&
    row.fileCount &&
    row.confirmed === 0
  )
    return 'Review finished'
  return FILES_HEADING[row.progress]
}

/**
 * The paragraphs under a row: why it is still here, and what would be lost.
 *
 * An empty list is a record with nothing to explain: a finished import says so in
 * its heading and its counts. The stopped case is the one that needs the most care:
 * whether the removal is a cancel decides whether the sentence is about what was
 * confirmed or about what is blocking that cancel.
 */
export function savedImportNote(row: SavedImportRow): string[] {
  if (row.progress === null)
    return [
      // A record that reads and could not be described is not offered for removal:
      // it still holds the only account of what it copied.
      row.removal.kind === RemovalAction.Discard
        ? 'Sozos can’t read this record, so it can’t check whether a file was left unfinished. It can be removed from this browser; nothing in Sia or your drive changes.'
        : 'Sozos could not describe this record this time. Reload the saved imports to read it again; nothing in Sia or your drive changes.',
      ...(row.reason ? [`Reason: ${row.reason}`] : [])
    ]
  if (row.holds === HOLDS.Objects)
    return [
      row.progress === PROGRESS.Complete
        ? 'This record points at objects the destination already holds rather than copying files, so there is nothing here to resume. It can be removed from this browser; nothing in Sia or your drive changes.'
        : 'This record points at objects the destination may not have pinned yet, and this screen cannot resume that copy. Removing the record removes the only list of what is left.'
    ]
  switch (row.progress) {
    case 'unclear':
      return [
        'A file or preview result is unclear. This record cannot be cancelled or forgotten here.'
      ]
    case 'previews-unresolved':
      return [
        'Sozos can’t confirm the preview results. Keep this record and check your files in the Sia app.'
      ]
    case 'stopped':
      return [stoppedNote(row)]
    case PROGRESS.Complete:
    case PROGRESS.PreviewsPending:
      return []
  }
}

/** What is holding a stopped copy here, said in the terms of its own blocker. */
function stoppedNote(row: SavedImportRow): string {
  const removal = row.removal
  if (removal.kind === RemovalAction.Cancel)
    return row.confirmed > 0
      ? `${row.confirmed} of ${row.fileCount ?? 0} files are already confirmed in Sia. The rest never started.`
      : 'No files here were written yet.'
  // A stopped copy of files offers a cancel or nothing, and every other answer is
  // the file that may have been written.
  const why: NoRemoval =
    removal.kind === 'none' ? removal.why : 'unresolved-file'
  switch (why) {
    case 'preview-checking':
      return 'An image preview here still needs checking. Keep this record until you check it.'
    case 'unreadable-preview':
      return 'Sozos can’t read a preview record for this import, so it stays here for recovery.'
    default:
      return 'A file here may have been written. Keep this record to check the results before removing it.'
  }
}

/** Everything a row can be asked to do, resume included. */
export type RowAction = RemovalAction

export interface RowButton {
  action: RowAction
  label: string
  /** Says which record, because a list of them says nothing on its own. */
  ariaLabel: string
}

/**
 * The buttons this row offers, in the order the record allows them.
 *
 * A record that can be resumed offers that first and its one removal follows. The
 * record decides both, so a button here is a button the press will accept.
 */
export function rowButtons(row: SavedImportRow): RowButton[] {
  const buttons: RowButton[] = []
  if (row.canResume)
    buttons.push({
      action: 'resume',
      label:
        row.progress === PROGRESS.PreviewsPending
          ? 'Continue previews'
          : 'Continue import',
      ariaLabel: `Continue ${row.id}`
    })
  const button = removalButton(row, row.removal)
  if (button) buttons.push(button)
  return buttons
}

function removalButton(
  row: SavedImportRow,
  removal: SavedImportRemoval
): RowButton | null {
  switch (removal.kind) {
    case 'cancel':
      return {
        action: RemovalAction.Cancel,
        label: 'Cancel saved import',
        ariaLabel: `Cancel ${row.id}`
      }
    case 'forget':
      return {
        action: RemovalAction.Forget,
        label: 'Forget local record',
        ariaLabel: `Forget ${row.id}`
      }
    case 'discard':
      return {
        action: RemovalAction.Discard,
        // The button says what it removes. A record of another mechanism was read,
        // so calling it unreadable would contradict the row above it.
        label:
          row.progress === null ? 'Remove unreadable record' : 'Remove record',
        ariaLabel: `Remove ${row.id}`
      }
    case 'none':
      return null
  }
}

export interface RemovalCopy {
  title: string
  body: string[]
  confirm: string
}

/**
 * What removing this record would mean, said before it happens.
 *
 * The unreadable case cannot say whether a file was left unfinished, the cancel
 * case has to say what is already confirmed, and forgetting is the only one that
 * costs the change hints a later import would have used.
 */
export function removalCopy(action: Removal, row: SavedImportRow): RemovalCopy {
  switch (action) {
    case RemovalAction.Discard:
      return discardCopy(row)
    case RemovalAction.Cancel:
      return {
        title: 'Cancel this saved import?',
        body: [
          row.confirmed > 0
            ? `${row.confirmed} of ${row.fileCount ?? 0} files are already confirmed in Sia, and the rest never started. Sozos will check again before cancelling.`
            : 'This record shows no file writes started. Sozos will check again before cancelling.',
          'Cancelling removes the saved selection from this browser. It does not delete files from Sia or your cloud drive.'
        ],
        confirm: 'Cancel saved import'
      }
    case RemovalAction.Forget:
      return {
        title: 'Forget this local record?',
        body: [
          'This removes the saved import and its related preview records from this browser. It does not delete files from Sia or your cloud drive.',
          'You won’t be able to resume from this record or use it to spot changes next time. Imports or previews that still need checking cannot be forgotten.'
        ],
        confirm: 'Forget local record'
      }
  }
}

/** What the record holds decides what removing it would take away. */
function discardCopy(row: SavedImportRow): RemovalCopy {
  if (row.progress === null)
    return {
      title: 'Remove this unreadable record?',
      body: [
        'Sozos can’t read this record, so it can’t tell you whether one of its files was left unfinished. Removing it discards that reminder.',
        'Nothing in Sia or your cloud drive is deleted or changed. A file that did arrive stays there, and a file that didn’t can be imported again.'
      ],
      confirm: 'Remove unreadable record'
    }
  return {
    title: 'Remove this record?',
    body: [
      row.progress === PROGRESS.Complete
        ? 'This record lists objects the destination already holds, so it holds no unfinished file to check.'
        : 'This record lists objects the destination may not have pinned. Removing it removes the only list of what is left.',
      'Nothing in Sia or your cloud drive is deleted or changed.'
    ],
    confirm: 'Remove record'
  }
}
