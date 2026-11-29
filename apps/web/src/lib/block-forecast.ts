import { SIA_OPTIMAL_DATA_BYTES } from '@sozos/sia-storage'
import { planWriteGroups } from '@sozos/transfer'

/**
 * The blocks an import will cost, computed from the reviewed sizes.
 *
 * A slab costs its payload capacity whether or not it is full, so the number worth
 * showing before a copy starts is how much of each block goes unused, ahead of total
 * size. The grouping here is the same function the coordinator runs
 * at execution, so the forecast cannot drift from the plan.
 */
export interface BlockForecast {
  groups: number
  slabs: number
  /** Payload capacity of the pinned blocks. */
  pinnedBytes: number
  /** Capacity a block holds but the reviewed files do not use. */
  paddingBytes: number
  /** Share of the pinned capacity that is padding, 0–100. */
  paddingPercent: number
}

export function forecastBlocks(
  items: readonly { id: string; path: string; size: number }[],
  limits: { maxBytes?: number; maxItems?: number } = {}
): BlockForecast {
  const payload = items.reduce(
    (total, item) => total + Math.max(0, item.size),
    0
  )
  if (!items.length)
    return {
      groups: 0,
      slabs: 0,
      pinnedBytes: 0,
      paddingBytes: 0,
      paddingPercent: 0
    }
  const groups = planWriteGroups(items, {
    maxBytes: limits.maxBytes ?? SIA_OPTIMAL_DATA_BYTES * 4,
    maxItems: limits.maxItems ?? 1024
  })
  const slabs = groups.reduce(
    (total, group) =>
      total + Math.max(1, Math.ceil(group.bytes / SIA_OPTIMAL_DATA_BYTES)),
    0
  )
  const pinnedBytes = slabs * SIA_OPTIMAL_DATA_BYTES
  return {
    groups: groups.length,
    slabs,
    pinnedBytes,
    paddingBytes: pinnedBytes - payload,
    paddingPercent: pinnedBytes
      ? Math.round(((pinnedBytes - payload) / pinnedBytes) * 100)
      : 0
  }
}
