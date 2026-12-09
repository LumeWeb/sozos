/**
 * What this browser holds, and what it did with it.
 *
 * A saved import is the only thing on the screen that a person cannot see, and a record
 * that will not read or will not clear leaves no trace anywhere else. These records name
 * the id and say which removal route ran, so a report can tell a record that was
 * cancelled from one that was compacted behind a person's back.
 */

export {
  listSavedImports,
  type NoRemoval,
  type SavedImportProgress,
  type SavedImportRemoval,
  type SavedImportRow
} from './row'
export { compactFinishedImports } from './compaction'
export {
  cancelSavedImport,
  discardUnreadableImport,
  forgetSavedImport,
  removeSavedImport
} from './removal'
