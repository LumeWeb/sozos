import { useEffect, useState } from 'react'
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
  const [inventory, setInventory] = useState<Inventory>({
    state: InventoryState.Idle,
    matches: []
  })
  const paths = JSON.stringify(
    plan?.items
      .filter((item) => isRunnableItem(item))
      .map((item) => item.selection.file.path) ?? []
  )

  useEffect(() => {
    if (!writer || !plan || !ready) return
    const current = plan.id
    const selected = JSON.parse(paths) as string[]
    let active = true
    setInventory((previous) => ({
      state: InventoryState.Checking,
      matches: previous.matches
    }))
    void inspectReviewDestination(writer, current, selected)
      .then((result) => {
        if (active && result.planId === current)
          setInventory({ state: InventoryState.Ready, matches: result.matches })
      })
      .catch((cause) => {
        if (active)
          setInventory({
            state: InventoryState.Error,
            matches: [],
            error: messageOf(cause)
          })
      })
    return () => {
      active = false
    }
  }, [paths, plan, ready, version, writer])

  return inventory
}
