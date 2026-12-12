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
import { planUploadGroups } from '@lumeweb/sia-upload-pool'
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

/**
 * Packs largest first into the fullest group that still has room.
 *
 * The packing is `@lumeweb/sia-upload-pool`'s: best-fit decreasing, sized from the
 * reviewed plan and ordered by the key it is given, so the same plan always yields
 * the same groups. This function states the key. A reviewed path is what a resumed
 * run recognises, so the path is the key: groups come back in path order and a size
 * tie breaks on the path, which keeps the progress list readable and lets a resume
 * pack the groups it would have packed.
 *
 * A plan names each path once, so the map hands back the item the group holds. A
 * path that appeared twice keeps both items apart by a suffix the group never
 * shows, so one cannot claim the other's bytes.
 */
export function planWriteGroups(
  items: readonly GroupableItem[],
  limits: GroupingLimits
): WriteGroup[] {
  const byKey = new Map<string, GroupableItem>()
  const plannable = items.map((item, index) => {
    // The packer keys its groups by the string it is given, and it breaks a size
    // tie on that same string. A reviewed path cannot be the whole key: two files
    // may share one, and a duplicate download is named `/a (1)`, which is what a
    // suffix on `/a` would spell. A NUL cannot appear in a path, so appending the
    // position to the path keeps every key unique while the path still decides the
    // order — the same groups a resumed run would have packed.
    const key = `${item.path}\u0000${index}`
    byKey.set(key, item)
    return { id: key, size: item.size }
  })
  return planUploadGroups(plannable, limits).map((group) => ({
    bytes: group.bytes,
    items: group.items.map((entry) => byKey.get(entry.id)!)
  }))
}
