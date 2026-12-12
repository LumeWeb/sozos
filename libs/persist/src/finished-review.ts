import {
  ItemState,
  OUTCOME,
  type TransferCheckpoint,
  NOT_COMMITTED
} from '@sozos/contracts'
import type { Storage } from 'unstorage'
import { reviewFinishedKey } from './keys'

/**
 * Whether a review was finished and every file either landed or was skipped as a
 * collision.
 *
 * The marker is written when a person finishes the review, and it counts only while
 * the plan below it still matches. A record whose items were retried or reviewed
 * again falls outside the marker.
 */
export async function isFinishedReview(
  storage: Storage,
  checkpoint: TransferCheckpoint
): Promise<boolean> {
  const marker: unknown = await storage.getItem(
    reviewFinishedKey(checkpoint.jobId)
  )
  if (!marker || typeof marker !== 'object' || Array.isArray(marker))
    return false
  const entry = marker as Record<string, unknown>
  return (
    Object.keys(entry).length === 2 &&
    entry.version === 1 &&
    entry.jobId === checkpoint.jobId &&
    checkpoint.plan.items.length > 0 &&
    checkpoint.plan.items.every(
      (item) =>
        item.state === ItemState.Completed ||
        (item.state === ItemState.Skipped &&
          item.outcome?.kind === OUTCOME.knownNotCommitted &&
          item.outcome.reason === NOT_COMMITTED.collisionSkipped &&
          !item.attemptId)
    )
  )
}
