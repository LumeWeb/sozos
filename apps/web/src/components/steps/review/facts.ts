import {
  ItemState,
  isCollisionSkip,
  isSettledSkip,
  isSourceReadFailure
} from '@sozos/contracts'
import type {
  ByteTransferPlan,
  FileTransferItem,
  ObservedDestinationFile
} from '@sozos/contracts'
import { isRunnableItem } from '@sozos/transfer'

/**
 * What is left to copy, counted once.
 *
 * Every number the review states is a function of the plan and the destination
 * check: what a run would copy, what is already at its destination, what is
 * finished, what nobody can retry and what was skipped on purpose. They are
 * answered together, so the headline, the conflict list and the resume note
 * cannot disagree.
 */

export interface ReviewFacts {
  /** The planned items a run would copy. */
  runnable: FileTransferItem[]
  /** Runnable items with nothing at their path in the destination. */
  unobstructed: number
  /** Runnable items whose path the destination already holds: the conflicts. */
  collided: number
  completed: number
  /** Files skipped because the destination already held their path. */
  skipped: number
  /** Files the source would not open while the review was prepared. */
  unreadable: number
  /** Their paths, because the review names what it would copy and why it won't. */
  unreadablePaths: string[]
  /**
   * Files a run will not copy that somebody has to check: a write nobody can
   * retry, and a file a run died on that the saved plan still holds as in
   * progress. Counting them together is what gives a review with nothing runnable
   * one way out.
   */
  blocked: number
  /**
   * Nothing is left to copy: every item is completed or skipped on purpose. A
   * preview resume still has previews to make, which the caller knows and this
   * does not.
   */
  settled: boolean
}

/** A file's path as the destination was asked about it. */
function pathOf(item: FileTransferItem): string {
  return item.selection.file.path
}

const EMPTY: ReviewFacts = {
  runnable: [],
  unobstructed: 0,
  collided: 0,
  completed: 0,
  skipped: 0,
  unreadable: 0,
  unreadablePaths: [],
  blocked: 0,
  settled: false
}

export function reviewFacts(
  plan: ByteTransferPlan | null,
  matches: readonly ObservedDestinationFile[]
): ReviewFacts {
  if (!plan) return EMPTY
  // The check asks only about paths a run would write, so a match is a
  // collision. Counting it against the runnable items is what keeps a completed
  // file out of the conflict list.
  const held = new Set(matches.map((file) => file.path))
  const runnable = plan.items.filter(isRunnableItem)
  const collided = runnable.filter((item) => held.has(pathOf(item))).length
  // A settled skip is not blocked: the collision the person chose and the file the
  // source would not read both leave nothing for a run, and counting either as
  // blocked is a review that says a person can still do something about it.
  const refused = plan.items.filter(isSourceReadFailure)
  const blocked = plan.items.filter(
    (item) =>
      !isRunnableItem(item) &&
      item.state !== ItemState.Completed &&
      !isSettledSkip(item)
  ).length
  return {
    runnable,
    collided,
    unobstructed: runnable.length - collided,
    completed: plan.items.filter((item) => item.state === ItemState.Completed)
      .length,
    skipped: plan.items.filter(isCollisionSkip).length,
    unreadable: refused.length,
    unreadablePaths: refused.map(pathOf),
    blocked,
    settled: plan.items.length > 0 && runnable.length === 0 && blocked === 0
  }
}
