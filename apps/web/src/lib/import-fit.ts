import { SelectionKind } from '@sozos/contracts'
import type {
  DestinationAccount,
  ObservedDestinationFile,
  TransferItem
} from '@sozos/contracts'
import {
  freesSpaceOnCommit,
  isRunnableItem,
  planWriteGroups
} from '@sozos/transfer'
import { SIA_OPTIMAL_DATA_BYTES } from '@sozos/sia-storage'
import { BIN_LIMITS, shareable } from './bins'

/**
 * Whether an account can hold this import at its highest point.
 *
 * A block costs its capacity whether it holds one file or two hundred, so the
 * figure that decides the answer is pinned blocks, not file bytes. The commits are
 * modelled as the run will make them: the same shareable rule, the same grouping,
 * and one step per copy the destination cannot pack. A forecast that grouped
 * differently from the executor would answer a question about a run nobody is
 * going to make.
 *
 * Replacements are the other half. A replacement uploads before it deletes, so
 * both copies are pinned until that delete lands, and the run writes the copies
 * that free space first for exactly that reason. Its highest point is what those
 * commits pin, plus whatever the adds need beyond what those deletes give back.
 */
export interface ImportFit {
  /** Bytes the run pins at its highest point, padding included. */
  peakBytes: number
  /** Bytes the run gives back as its replacements delete, in blocks. */
  freedBytes: number
  /** Bytes the account has pinned now. */
  pinnedBytes: number
  /** Bytes the account has free now. */
  freeBytes: number
  /** Bytes the run needs beyond the free space it already has; zero is a fit. */
  neededBytes: number
  /** Whether the account can hold the run. */
  fits: boolean
  /** How much more the run needs than the account has free. */
  shortBytes: number
}

/** One destination commit: a packed group, or a copy that keeps its own. */
interface Step {
  items: TransferItem[]
}

/**
 * The commits the run will make, in the order it makes them.
 *
 * The rule is the executor's: a copy that may share a commit is grouped, and
 * everything else — a version, a replacement the destination cannot split from its
 * delete, an empty file — keeps a commit of its own.
 */
function stepsOf(
  items: readonly TransferItem[],
  groupedReplacements: boolean
): Step[] {
  const runnable = items.filter(isRunnableItem)
  const shareableItems = runnable.filter((item) =>
    shareable(item, groupedReplacements)
  )
  const byId = new Map(shareableItems.map((item) => [item.id, item] as const))
  const groups = planWriteGroups(
    shareableItems.flatMap((item) =>
      item.selection.kind === SelectionKind.File
        ? [
            {
              id: item.id,
              path: item.selection.file.path,
              size: item.selection.file.size
            }
          ]
        : []
    ),
    BIN_LIMITS
  )
  const placement = new Map<string, Step>()
  for (const group of groups) {
    const step: Step = {
      items: group.items.map((entry) => byId.get(entry.id)!)
    }
    for (const member of step.items) placement.set(member.id, step)
  }
  const steps: Step[] = []
  const emitted = new Set<Step>()
  for (const item of runnable) {
    const step = placement.get(item.id)
    if (!step) {
      steps.push({ items: [item] })
      continue
    }
    if (emitted.has(step)) continue
    emitted.add(step)
    steps.push(step)
  }
  return steps
}

/** The blocks one commit pins: its payload rounded up, at least one. */
function blocksOf(step: Step): number {
  const bytes = step.items.reduce(
    (total, item) =>
      total +
      (item.selection.kind === SelectionKind.File
        ? item.selection.file.size
        : 0),
    0
  )
  if (!(bytes > 0)) return 1
  return Math.max(1, Math.ceil(bytes / SIA_OPTIMAL_DATA_BYTES))
}

function blocksIn(steps: readonly Step[]): number {
  return steps.reduce((total, step) => total + blocksOf(step), 0)
}

/**
 * The blocks a deleted copy gives back.
 *
 * A block is unpinned when nothing is left in it, so only the whole blocks the
 * deleted copy filled by itself come back: a copy that shared its block with a
 * neighbour gives back nothing, and crediting its bytes would admit a run on space
 * it will not have.
 */
/**
 * The highest the wave reaches while its commits are in flight.
 *
 * A rail is one commit, and the pool keeps as many in flight as the device has
 * rails: the wave's peak is the heaviest window of that many commits, not the sum
 * of every commit it will ever make. Summing is what refuses a large re-import on
 * a large account.
 */
function inFlightPeak(
  steps: readonly Step[],
  rails: number | undefined
): number {
  if (rails === undefined) return blocksIn(steps) * SIA_OPTIMAL_DATA_BYTES
  const blocks = steps
    .map(blocksOf)
    .sort((a, b) => b - a)
    .slice(0, Math.max(1, rails))
  return (
    blocks.reduce((total, block) => total + block, 0) * SIA_OPTIMAL_DATA_BYTES
  )
}

function freedBlocks(item: TransferItem, sizes: Map<string, number>): number {
  const selection = item.selection
  if (selection.kind !== SelectionKind.File) return 0
  const size = sizes.get(selection.file.path)
  if (size === undefined || !(size > 0)) return 0
  return Math.floor(size / SIA_OPTIMAL_DATA_BYTES)
}

/**
 * Whether two measurements state the same thing.
 *
 * The review publishes its measurement to the context whenever it recomputes, and
 * the plan it computes from can be a new object for the same decisions. Publishing
 * by identity would set state on every render, which is a render loop; publishing
 * by value is a no-op when nothing moved.
 */
export function sameImportFit(
  a: ImportFit | null,
  b: ImportFit | null
): boolean {
  if (a === null || b === null) return a === b
  return (
    a.peakBytes === b.peakBytes &&
    a.freedBytes === b.freedBytes &&
    a.pinnedBytes === b.pinnedBytes &&
    a.freeBytes === b.freeBytes &&
    a.neededBytes === b.neededBytes &&
    a.fits === b.fits &&
    a.shortBytes === b.shortBytes
  )
}

export function importFit(facts: {
  items: readonly TransferItem[]
  /** What the review's destination check found, with each copy's size. */
  observed: readonly ObservedDestinationFile[]
  account: DestinationAccount
  /** Whether the destination commits a reviewed replacement with its upload. */
  groupedReplacements: boolean
  /** How many commits the run keeps in flight at once. */
  rails?: number
  limits?: { maxBytes?: number; maxItems?: number }
}): ImportFit {
  const steps = stepsOf(facts.items, facts.groupedReplacements)
  // One pass over the inventory, not one per replaced file: a re-import of a
  // library is thousands of them.
  const sizes = new Map(
    facts.observed.map((file) => [file.path, file.size] as const)
  )
  const freeing = steps.filter((step) => step.items.some(freesSpaceOnCommit))
  const adds = steps.filter((step) => !step.items.some(freesSpaceOnCommit))
  const freedBlocksTotal = freeing.reduce(
    (total, step) =>
      total +
      step.items.reduce((sum, item) => sum + freedBlocks(item, sizes), 0),
    0
  )
  const freedBytes = freedBlocksTotal * SIA_OPTIMAL_DATA_BYTES
  // Replacements land first, so their commits are pinned alongside the copies they
  // replace, and only what the adds need beyond that remains to be found. Two
  // points decide it: the highest the freeing wave reaches while it is in flight,
  // and the state it leaves behind for the adds.
  const freeingBytes = blocksIn(freeing) * SIA_OPTIMAL_DATA_BYTES
  const addsBytes = blocksIn(adds) * SIA_OPTIMAL_DATA_BYTES
  const inFlightBytes = inFlightPeak(freeing, facts.rails)
  const neededBytes = Math.max(
    inFlightBytes,
    freeingBytes + addsBytes - freedBytes
  )
  const { freeBytes, pinnedBytes } = facts.account
  return {
    peakBytes: pinnedBytes + neededBytes,
    freedBytes,
    pinnedBytes,
    freeBytes,
    neededBytes,
    fits: neededBytes <= freeBytes,
    shortBytes: Math.max(0, neededBytes - freeBytes)
  }
}
