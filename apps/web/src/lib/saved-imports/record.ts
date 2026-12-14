import type { Storage } from 'unstorage'
import {
  ExecutionStatus,
  isSettledSkip,
  ItemState,
  type ByteTransferPlan,
  type TransferCheckpoint,
  PlanMechanism,
  OUTCOME
} from '@sozos/contracts'
import { isFinishedReview, readStoredCheckpoint } from '@sozos/persist'
import { itemOutcome } from '@sozos/transfer'

/**
 * What a stored record says, read without deciding anything about the screen.
 *
 * `terminal` is the one answer to "is this copy finished", asked of a record of files
 * and of a record of objects alike, because compaction, removal and the listing must
 * agree before any of them deletes or promises anything.
 */
/** What a listed id turned out to be. */
export type SavedImportRead =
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

export async function readSavedImport(
  storage: Storage,
  id: string,
  keys?: readonly string[]
): Promise<SavedImportRead> {
  const checkpoint = await readStoredCheckpoint(storage, id, keys)
  if (!checkpoint) return { kind: 'gone' }
  const plan = checkpoint.plan
  // The other mechanism points at objects the destination already holds. The
  // record reads, so it is described as what it is rather than as data the app
  // failed to parse, and the answer says which mechanism so a report can too.
  if (plan.mechanism !== PlanMechanism.Bytes)
    return { kind: 'unresumable', mechanism: plan.mechanism, checkpoint }
  return { kind: 'record', checkpoint: { ...checkpoint, plan } }
}

export async function terminal(
  storage: Storage,
  checkpoint: TransferCheckpoint
): Promise<boolean> {
  // Asked of any record: a copy this screen cannot resume is still finished or
  // unfinished, and a finished one is a record every pass may compact.
  //
  // `CompletedWithErrors` is the engine saying the run ended without every file
  // landing, and the item check below is what says whether anything is still owed: a
  // failed, unknown, or unanswered file breaks it, while a file the source would not
  // read does not. Reading that status as unfinished offered a cancel over an import
  // with nothing left to cancel and kept the record forever.
  return (
    (checkpoint.status === ExecutionStatus.Completed ||
      checkpoint.status === ExecutionStatus.CompletedWithErrors ||
      (await isFinishedReview(storage, checkpoint))) &&
    // A finished record is one where every file landed or was settled by the review
    // itself: the collision a person chose and the file the source would not open.
    checkpoint.plan.items.every(
      (item) =>
        (item.state === ItemState.Completed &&
          itemOutcome(item) === 'committed') ||
        isSettledSkip(item)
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
  if (item.outcome?.kind === OUTCOME.committed) return true
  // The saved format only records this outcome without an object id, receipt or
  // acknowledged removal, so it states that the write did not land.
  if (item.outcome?.kind === OUTCOME.knownNotCommitted) return true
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
export function nothingUnresolved(checkpoint: TransferCheckpoint): boolean {
  return (
    checkpoint.plan.mechanism === PlanMechanism.Bytes &&
    checkpoint.plan.items.every(settled)
  )
}
