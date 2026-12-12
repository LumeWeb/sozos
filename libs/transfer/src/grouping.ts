/**
 * Which reviewed files may share one destination write.
 *
 * Sia packs objects into shared slabs, and a slab costs its payload capacity in
 * quota whether or not it is full: the indexer charges `minShards × sectorSize`
 * per pinned slab, and a packed upload pads its trailing slab. One packer per file
 * therefore writes a 40 MiB slab for a 19 KB photo.
 *
 * The grouping is derived: the plan fixes each item's path and size, so the same plan
 * always yields the same groups. Nothing here reads a clock, holds a
 * file back for better packing, or depends on what already succeeded. A resumed run
 * groups what is left.
 */

import { SelectionKind } from '@sozos/contracts'
import { compareText } from './order'
import type { TransferItem } from '@sozos/contracts'

/**
 * Whether this item's commit removes a copy the destination already holds.
 *
 * Both replacement actions upload before they delete, so the old copy stays pinned
 * beside the new one until that delete lands, and its space comes back then. Adding
 * a version keeps what was there, so nothing is freed.
 */
export function freesSpaceOnCommit(item: TransferItem): boolean {
  if (item.selection.kind !== SelectionKind.File) return false
  const action = item.selection.conflict?.action
  return action === 'overwrite-current' || action === 'replace-if-current'
}

/**
 * Runs the steps that free space before the ones that only add.
 *
 * A replacement uploads before it deletes, so its old copy is pinned alongside the
 * new one until the following delete. Run first, each delete pays for later adds;
 * run in plan order, an add that happens to come first has to fit beside a copy
 * nothing has freed yet. A plan that only replaces has nothing to protect, and one
 * that only adds has nothing to free, so both keep plan order.
 */
export function replacementsFirst<T>(
  steps: readonly T[],
  freesSpace: (step: T) => boolean
): T[] {
  const freeing = steps.filter((step) => freesSpace(step))
  if (freeing.length === 0 || freeing.length === steps.length) return [...steps]
  return [...freeing, ...steps.filter((step) => !freesSpace(step))]
}

export interface GroupableItem {
  id: string
  path: string
  /** Reviewed size in bytes; a group is filled from this, not from a read. */
  size: number
}

export interface WriteGroup {
  items: GroupableItem[]
  bytes: number
}

export interface GroupingLimits {
  /** Payload one group may reach, normally four slabs. */
  maxBytes: number
  /**
   * Items one group may hold. The limit is about the person: it caps how many rows a
   * failed commit can put in front of them.
   */
  maxItems: number
}

function byPath(left: GroupableItem, right: GroupableItem): number {
  if (left.path === right.path) return compareText(left.id, right.id)
  return compareText(left.path, right.path)
}

function bySizeThenPath(left: GroupableItem, right: GroupableItem): number {
  if (left.size !== right.size) return right.size - left.size
  return byPath(left, right)
}

/**
 * Packs largest first into the fullest group that still has room.
 *
 * Best-fit decreasing beat every other rule on all eight simulated distributions
 * (`benches/packing-sim.mjs`, `docs/plans/packing-policy.md`). Next-fit in path
 * order reached 200 slabs where 150 would do, and sat 21 % above the best rule on
 * its worst distribution.
 *
 * Two properties are fixed. Sizes come from the reviewed plan, and the tiebreak is
 * the path, so a resumed run regroups the remaining files into the groups it would
 * have made. The result comes back in path order, so the progress list stays
 * readable even though packing filled it by size.
 */
export function planWriteGroups(
  items: readonly GroupableItem[],
  limits: GroupingLimits
): WriteGroup[] {
  const maxBytes = Math.max(1, Math.floor(limits.maxBytes))
  const maxItems = Math.max(1, Math.floor(limits.maxItems))
  const open: WriteGroup[] = []
  for (const item of [...items].sort(bySizeThenPath)) {
    if (!Number.isSafeInteger(item.size) || item.size < 0)
      throw new Error(`Reviewed size is unusable for ${item.path}`)
    // A review admits an empty file. Nothing packs with it — there is no byte to
    // account for — so it is its own group and the destination answers for it.
    if (item.size === 0) {
      open.push({ items: [item], bytes: 0 })
      continue
    }
    // The fullest group that can still take it: first fit over descending sizes.
    let best: WriteGroup | undefined
    for (const group of open) {
      if (group.items.length >= maxItems) continue
      if (group.bytes + item.size > maxBytes) continue
      if (!best || group.bytes > best.bytes) best = group
    }
    if (best) {
      best.items.push(item)
      best.bytes += item.size
      continue
    }
    open.push({ items: [item], bytes: item.size })
  }
  return open
    .map((group) => ({ ...group, items: [...group.items].sort(byPath) }))
    .sort((left, right) => byPath(left.items[0]!, right.items[0]!))
}
