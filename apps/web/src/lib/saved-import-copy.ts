import type { SavedImportRow } from './saved-imports'

/**
 * What a saved import's row says, and what removing it would say.
 *
 * A row's explanation answers one question: what this record is holding on to.
 * The answer is a switch on the status the record already carries, and each
 * case is a sentence.
 */

/** The heading a record earns: what it is, not what state it is in. */
export function savedImportHeading(row: SavedImportRow): string {
  switch (row.status) {
    case 'unreadable':
      return 'A record Sozos can’t read'
    case 'unsupported':
      return 'A record Sozos can’t resume'
    case 'unsupported-unfinished':
      return 'A copy of stored objects stopped part-way'
    case 'unreadable-previews':
      return 'Preview results need checking'
    case 'needs-checking':
      return 'A copy needs checking'
    case 'previews-pending':
      return 'Image previews still waiting'
    case 'unfinished':
      return 'Import stopped part-way'
    case 'completed':
      return row.fileCount && row.confirmed === 0
        ? 'Review finished'
        : 'Import complete'
  }
}

/**
 * The paragraphs under a row: why it is still here, and what would be lost.
 *
 * An empty list is a record with nothing to explain: a finished import says so
 * in its heading and its counts. The unfinished case is the one that needs the
 * most care: whether cancelling is possible decides whether the sentence is
 * about what was confirmed or about what is blocking the cancel.
 */
export function savedImportNote(row: SavedImportRow): string[] {
  switch (row.status) {
    case 'unreadable':
      return [
        // A record that reads and could not be described is not offered for
        // removal: it still holds the only account of what it copied.
        row.canDiscard
          ? 'Sozos can’t read this record, so it can’t check whether a file was left unfinished. It can be removed from this browser; nothing in Sia or your drive changes.'
          : 'Sozos could not describe this record this time. Reload the saved imports to read it again; nothing in Sia or your drive changes.',
        ...(row.unreadableReason ? [`Reason: ${row.unreadableReason}`] : [])
      ]
    case 'unsupported':
      return [
        'This record points at objects the destination already holds rather than copying files, so there is nothing here to resume. It can be removed from this browser; nothing in Sia or your drive changes.'
      ]
    case 'unsupported-unfinished':
      return [
        'This record points at objects the destination may not have pinned yet, and this screen cannot resume that copy. Removing the record removes the only list of what is left.'
      ]
    case 'needs-checking':
      return [
        'A file or preview result is unclear. This record cannot be cancelled or forgotten here.'
      ]
    case 'unfinished':
      return [unfinishedNote(row)]
    case 'unreadable-previews':
      return [
        'Sozos can’t confirm the preview results. Keep this record and check your files in the Sia app.'
      ]
    case 'completed':
    case 'previews-pending':
      return []
  }
}

function unfinishedNote(row: SavedImportRow): string {
  if (row.canCancel)
    return row.confirmed > 0
      ? `${row.confirmed} of ${row.fileCount ?? 0} files are already confirmed in Sia. The rest never started.`
      : 'No files here were written yet.'
  switch (row.cancelBlock) {
    case 'preview-checking':
      return 'An image preview here still needs checking. Keep this record until you check it.'
    case 'unreadable-preview':
      return 'Sozos can’t read a preview record for this import, so it stays here for recovery.'
    default:
      return 'A file here may have been written. Keep this record to check the results before removing it.'
  }
}

/** Which of the three removals a row offers. */
export enum RemovalAction {
  Cancel = 'cancel',
  Discard = 'discard',
  Forget = 'forget'
}

/** Everything a row can be asked to do, resume included. */
export type RowAction = RemovalAction | 'resume'

export interface RowButton {
  action: RowAction
  label: string
  /** Says which record, because a list of them says nothing on its own. */
  ariaLabel: string
}

/**
 * The buttons this row offers, in the order the record allows them.
 *
 * A record that can be resumed offers that first, the removals follow, and each
 * one is offered only when the record says it is allowed. Every flag the record
 * carries is read here, where the whole list is visible at once.
 */
export function rowButtons(row: SavedImportRow): RowButton[] {
  const buttons: RowButton[] = []
  if (row.canResume)
    buttons.push({
      action: 'resume',
      label:
        row.status === 'previews-pending'
          ? 'Continue previews'
          : 'Continue import',
      ariaLabel: `Continue ${row.id}`
    })
  if (row.canCancel)
    buttons.push({
      action: RemovalAction.Cancel,
      label: 'Cancel saved import',
      ariaLabel: `Cancel ${row.id}`
    })
  if (row.canForget)
    buttons.push({
      action: RemovalAction.Forget,
      label: 'Forget local record',
      ariaLabel: `Forget ${row.id}`
    })
  if (row.canDiscard)
    buttons.push({
      action: RemovalAction.Discard,
      // The button says what it removes. A record of another mechanism was read, so
      // calling it unreadable would contradict the row above it.
      label: row.status.startsWith('unsupported')
        ? 'Remove record'
        : 'Remove unreadable record',
      ariaLabel: `Remove ${row.id}`
    })
  return buttons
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
export function removalCopy(
  action: RemovalAction,
  row: SavedImportRow
): RemovalCopy {
  switch (action) {
    case RemovalAction.Discard:
      if (row.status === 'unsupported-unfinished')
        return {
          title: 'Remove this record?',
          body: [
            'This record lists objects the destination may not have pinned. Removing it removes the only list of what is left.',
            'Nothing in Sia or your cloud drive is deleted or changed.'
          ],
          confirm: 'Remove record'
        }
      if (row.status === 'unsupported')
        return {
          title: 'Remove this record?',
          body: [
            'This record lists objects the destination already holds, so it holds no unfinished file to check.',
            'Nothing in Sia or your cloud drive is deleted or changed.'
          ],
          confirm: 'Remove record'
        }
      return {
        title: 'Remove this unreadable record?',
        body: [
          'Sozos can’t read this record, so it can’t tell you whether one of its files was left unfinished. Removing it discards that reminder.',
          'Nothing in Sia or your cloud drive is deleted or changed. A file that did arrive stays there, and a file that didn’t can be imported again.'
        ],
        confirm: 'Remove unreadable record'
      }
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
