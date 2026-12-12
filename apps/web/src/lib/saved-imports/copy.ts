import {
  HOLDS,
  NO_REMOVAL,
  PROGRESS,
  RemovalAction,
  type NoRemoval,
  type Removal,
  type SavedImportProgress,
  type SavedImportRow
} from './row'

export { RemovalAction } from './row'
export type { Removal } from './row'

/**
 * What a saved import's row says, and what removing it would say.
 *
 * A row's explanation answers one question: what this record is holding on to. The
 * answer is read from the record's facts — what it holds, how far it got, and the one
 * removal it allows — so a sentence about a copy of stored objects cannot appear under
 * a record of files, and a removal the row offers cannot be described as one it
 * refuses.
 *
 * Each sentence lives in a table keyed by one fact. A table over two facts would
 * rebuild the combination this module exists to avoid, so a second fact is read by an
 * early return before the table is consulted.
 */

/** A record whose plan could not be read has no progress and no facts to state. */
const UNREADABLE_HEADING = 'A record Sozos can’t read'

/** The heading a copy of files earns at each progress it can report. */
const HEADING: Record<SavedImportProgress, string> = {
  [PROGRESS.PreviewsUnresolved]: 'Preview results need checking',
  [PROGRESS.Unclear]: 'A copy needs checking',
  [PROGRESS.PreviewsPending]: 'Image previews still waiting',
  [PROGRESS.Stopped]: 'Import stopped part-way',
  [PROGRESS.Complete]: 'Import complete'
}

/** The heading a record earns: what it is, not what state it is in. */
export function savedImportHeading(row: SavedImportRow): string {
  if (row.progress === null) return UNREADABLE_HEADING
  if (row.holds === HOLDS.Objects) return objectHeading(row.progress)
  // A finished review that confirmed nothing leaves the import incomplete; a record
  // that lists no files at all never had anything to confirm.
  if (
    row.progress === PROGRESS.Complete &&
    row.fileCount &&
    row.confirmed === 0
  )
    return 'Review finished'
  return HEADING[row.progress]
}

/** A record of objects is never resumed by this screen, finished or not. */
function objectHeading(progress: SavedImportProgress): string {
  if (progress === PROGRESS.Complete) return 'A record Sozos can’t resume'
  return 'A copy of stored objects stopped part-way'
}

/** What a record this screen cannot read says about itself. */
const UNREADABLE: Record<'discard' | 'none', string> = {
  // A record that reads and could not be described is not offered for removal: it
  // still holds the only account of what it copied.
  discard:
    'Sozos can’t read this record, so it can’t check whether a file was left unfinished. It can be removed from this browser; nothing in Sia or your drive changes.',
  none: 'Sozos could not describe this record this time. Reload the saved imports to read it again; nothing in Sia or your drive changes.'
}

/** What a record of objects says, by whether the copy finished. */
const OBJECTS: Record<'finished' | 'unfinished', string> = {
  finished:
    'This record points at objects the destination already holds rather than copying files, so there is nothing here to resume. It can be removed from this browser; nothing in Sia or your drive changes.',
  unfinished:
    'This record points at objects the destination may not have pinned yet, and this screen cannot resume that copy. Removing the record removes the only list of what is left.'
}

/** The paragraph a copy of files earns at each progress it can report. */
const NOTE: Record<SavedImportProgress, string> = {
  [PROGRESS.PreviewsUnresolved]:
    'Sozos can’t confirm the preview results. Keep this record and check your files in the Sia app.',
  [PROGRESS.Unclear]:
    'A file or preview result is unclear. This record cannot be cancelled or forgotten here.',
  [PROGRESS.PreviewsPending]: '',
  [PROGRESS.Stopped]: '',
  [PROGRESS.Complete]: ''
}

/** What is blocking a stopped copy that offers no removal, in its own terms. */
const BLOCKED: Record<NoRemoval, string> = {
  [NO_REMOVAL.UnresolvedFile]:
    'A file here may have been written. Keep this record to check the results before removing it.',
  [NO_REMOVAL.CheckResults]:
    'A file or preview result is unclear. This record cannot be cancelled or forgotten here.',
  [NO_REMOVAL.PreviewChecking]:
    'An image preview here still needs checking. Keep this record until you check it.',
  [NO_REMOVAL.UnreadablePreview]:
    'Sozos can’t read a preview record for this import, so it stays here for recovery.',
  [NO_REMOVAL.Undescribed]:
    'Sozos could not describe this record this time. Reload the saved imports to read it again; nothing in Sia or your drive changes.'
}

/**
 * The paragraphs under a row: why it is still here, and what would be lost.
 *
 * An empty list is a record with nothing to explain: a finished import says so in its
 * heading and its counts. The stopped case is the one that needs the most care:
 * whether the removal is a cancel decides whether the sentence is about what was
 * confirmed or about what is blocking that cancel.
 */
export function savedImportNote(row: SavedImportRow): string[] {
  if (row.progress === null) {
    const note = unreadableNote(row)
    if (row.reason) return [note, `Reason: ${row.reason}`]
    return [note]
  }
  if (row.holds === HOLDS.Objects) return [objectsNote(row.progress)]
  if (row.progress === PROGRESS.Stopped) return [stoppedNote(row)]
  const note = NOTE[row.progress]
  if (!note) return []
  return [note]
}

/** Why a record this screen cannot read is still here, and whether it may be removed. */
function unreadableNote(row: SavedImportRow): string {
  if (row.removal.kind === RemovalAction.Discard) return UNREADABLE.discard
  return UNREADABLE.none
}

/** What a record of objects holds, by whether the copy finished. */
function objectsNote(progress: SavedImportProgress): string {
  if (progress === PROGRESS.Complete) return OBJECTS.finished
  return OBJECTS.unfinished
}

/** A stopped copy that can be cancelled says what it would leave behind. */
function stoppedNote(row: SavedImportRow): string {
  const removal = row.removal
  if (removal.kind === RemovalAction.Cancel) return confirmedNote(row)
  // A stopped copy of files offers a cancel or nothing, and every other answer is
  // the file that may have been written.
  if (removal.kind === 'none') return BLOCKED[removal.why]
  return BLOCKED[NO_REMOVAL.UnresolvedFile]
}

/** How much of a cancelled import is already in Sia, which is its whole risk. */
function confirmedNote(row: SavedImportRow): string {
  if (row.confirmed === 0) return 'No files here were written yet.'
  return `${row.confirmed} of ${row.fileCount ?? 0} files are already confirmed in Sia. The rest never started.`
}

/** Everything a row can be asked to do, resume included. */
export type RowAction = RemovalAction

export interface RowButton {
  action: RowAction
  label: string
  /** Says which record, because a list of them says nothing on its own. */
  ariaLabel: string
}

/** What the discard button removes, which the row above it has already said. */
function discardLabel(row: SavedImportRow): string {
  if (row.progress === null) return 'Remove unreadable record'
  return 'Remove record'
}

/** The label on a resume, which says what it resumes. */
function resumeLabel(row: SavedImportRow): string {
  if (row.progress === PROGRESS.PreviewsPending) return 'Continue previews'
  return 'Continue import'
}

/**
 * The button each removal route carries.
 *
 * A route reaches the screen through this table or not at all, so a route added to the
 * set fails to compile here rather than producing a button with no dialogue behind it.
 */
const REMOVAL_BUTTON: Record<Removal, (row: SavedImportRow) => RowButton> = {
  [RemovalAction.Cancel]: (row) => ({
    action: RemovalAction.Cancel,
    label: 'Cancel saved import',
    ariaLabel: `Cancel ${row.id}`
  }),
  [RemovalAction.Forget]: (row) => ({
    action: RemovalAction.Forget,
    label: 'Forget local record',
    ariaLabel: `Forget ${row.id}`
  }),
  [RemovalAction.Discard]: (row) => ({
    action: RemovalAction.Discard,
    // The button says what it removes. A record of another mechanism was read, so
    // calling it unreadable would contradict the row above it.
    label: discardLabel(row),
    ariaLabel: `Remove ${row.id}`
  })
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
      action: RemovalAction.Resume,
      label: resumeLabel(row),
      ariaLabel: `Continue ${row.id}`
    })
  if (row.removal.kind !== 'none')
    buttons.push(REMOVAL_BUTTON[row.removal.kind](row))
  return buttons
}

export interface RemovalCopy {
  title: string
  body: string[]
  confirm: string
}

/** What cancelling risks, said before it happens. */
function cancelRisk(row: SavedImportRow): string {
  if (row.confirmed === 0)
    return 'This record shows no file writes started. Sozos will check again before cancelling.'
  return `${row.confirmed} of ${row.fileCount ?? 0} files are already confirmed in Sia, and the rest never started. Sozos will check again before cancelling.`
}

/**
 * What removing this record would mean, said before it happens.
 *
 * The unreadable case cannot say whether a file was left unfinished, the cancel case
 * has to say what is already confirmed, and forgetting is the only one that costs the
 * change hints a later import would have used.
 */
const DIALOGUE: Record<Removal, (row: SavedImportRow) => RemovalCopy> = {
  [RemovalAction.Cancel]: (row) => ({
    title: 'Cancel this saved import?',
    body: [
      cancelRisk(row),
      'Cancelling removes the saved selection from this browser. It does not delete files from Sia or your cloud drive.'
    ],
    confirm: 'Cancel saved import'
  }),
  [RemovalAction.Forget]: () => ({
    title: 'Forget this local record?',
    body: [
      'This removes the saved import and its related preview records from this browser. It does not delete files from Sia or your cloud drive.',
      'You won’t be able to resume from this record or use it to spot changes next time. Imports or previews that still need checking cannot be forgotten.'
    ],
    confirm: 'Forget local record'
  }),
  [RemovalAction.Discard]: (row) => discardCopy(row)
}

export function removalCopy(action: Removal, row: SavedImportRow): RemovalCopy {
  return DIALOGUE[action](row)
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
      heldObjectsNote(row.progress),
      'Nothing in Sia or your cloud drive is deleted or changed.'
    ],
    confirm: 'Remove record'
  }
}

/** What removing a record of objects takes with it, by whether the copy finished. */
function heldObjectsNote(progress: SavedImportProgress): string {
  if (progress === PROGRESS.Complete)
    return 'This record lists objects the destination already holds, so it holds no unfinished file to check.'
  return 'This record lists objects the destination may not have pinned. Removing it removes the only list of what is left.'
}
