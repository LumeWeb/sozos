import { useEffect, useMemo, useState } from 'react'
import { messageOf } from '@sozos/contracts'
import type {
  ByteTransferPlan,
  ObservedDestinationFile
} from '@sozos/contracts'
import { isRunnableItem } from '@sozos/transfer'
import type { SiaStorageWriter } from '@sozos/sia-storage'
import {
  InventoryState,
  inspectReviewDestination
} from '@/lib/review-inventory'

/**
 * What the destination already holds, for the files this run would write.
 *
 * The read is what turns "this file is already there" from a surprise into a
 * question. It is re-run only when the answer could have changed (a different plan,
 * a different destination, or a person asking again), because a check that
 * keeps repeating itself is a destination being read while nobody is looking.
 *
 * A path that a run will not touch is left out: an item whose last write is
 * uncertain is listed for review but never retried implicitly, so asking the
 * destination about it would describe work that will not happen.
 */
export type Inventory = {
  state: InventoryState
  matches: readonly ObservedDestinationFile[]
  error?: string
}

/** Nothing has been asked of the destination. */
/**
 * The same empty list and the same unanswered answer every render: a fresh array or
 * object is a new input to the memos that walk the plan, which would re-scan it for
 * as long as the destination takes to answer.
 */
const NO_MATCHES: Inventory['matches'] = []
const UNCHECKED: Inventory = { state: InventoryState.Idle, matches: NO_MATCHES }

/** The question one read answers: which plan, where, and at whose asking. */
type Ask = {
  plan: ByteTransferPlan
  writer: SiaStorageWriter
  paths: string
  version: number
}

/** What a read answered, and the question it answered it for. */
type Answer = {
  ask: Ask
  inventory: Inventory
}

function sameAsk(a: Ask, b: Ask): boolean {
  return (
    a.plan === b.plan &&
    a.writer === b.writer &&
    a.paths === b.paths &&
    a.version === b.version
  )
}

export function useDestinationInventory({
  plan,
  writer,
  ready,
  version
}: {
  plan: ByteTransferPlan | null
  writer: SiaStorageWriter | null
  /** Preparation has finished and there is a plan to check against. */
  ready: boolean
  /** Bumped by a person asking for another check. */
  version: number
}): Inventory {
  const [answer, setAnswer] = useState<Answer | null>(null)
  const paths = JSON.stringify(
    plan?.items
      .filter((item) => isRunnableItem(item))
      .map((item) => item.selection.file.path) ?? []
  )
  // The files the last answer named stay readable while the next read runs — but
  // only for the plan and the destination that answer was about: another drive's
  // file list is not this drive's "already there".
  const held =
    answer && answer.ask.plan === plan && answer.ask.writer === writer
      ? answer.inventory.matches
      : NO_MATCHES
  const checking = useMemo<Inventory>(
    () => ({ state: InventoryState.Checking, matches: held }),
    [held]
  )

  useEffect(() => {
    if (!plan || !writer || !ready) return
    const ask: Ask = { plan, writer, paths, version }
    const planId = plan.id
    const selected = JSON.parse(paths) as string[]
    let active = true
    void inspectReviewDestination(writer, planId, selected)
      .then((result) => {
        if (!active || result.planId !== planId) return
        setAnswer({
          ask,
          inventory: { state: InventoryState.Ready, matches: result.matches }
        })
      })
      .catch((cause) => {
        if (!active) return
        setAnswer({
          ask,
          inventory: {
            state: InventoryState.Error,
            matches: [],
            error: messageOf(cause)
          }
        })
      })
    return () => {
      active = false
    }
  }, [paths, plan, ready, version, writer])

  // A check needs a plan, a destination and preparation finished: without them
  // there is nothing to ask about. An answer to another question is not this
  // render's answer.
  if (!plan || !writer || !ready) return UNCHECKED
  if (answer && sameAsk(answer.ask, { plan, writer, paths, version }))
    return answer.inventory
  return checking
}
