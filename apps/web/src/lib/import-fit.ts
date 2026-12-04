import type {
  DestinationAccount,
  FileResource,
  ObservedDestinationFile,
  TransferItem
} from '@sozos/contracts'
import { freesSpaceOnCommit, isRunnableItem } from '@sozos/transfer'
import { forecastBlocks } from './block-forecast'
import { BIN_LIMITS, type Bin } from './bins'

/**
 * Whether an account can hold this import at its highest point.
 *
 * A block costs its capacity whether it holds one file or two hundred, so the
 * figure that decides the answer is pinned blocks, not file bytes. Replacements
 * are the other half: a replacement uploads before it deletes, so both copies are
 * pinned until that delete lands, and the run writes them first for exactly that
 * reason. The highest point is therefore what the replacements pin, plus whatever
 * the adds need beyond what those deletes free.
 *
 * The two classes are forecast apart because the run writes them apart: each wave
 * fills its own blocks and pads its own trailing one.
 */
export interface ImportFit {
  /** Bytes the run pins at its highest point, padding included. */
  peakBytes: number
  /** Bytes the run gives back as its replacements delete. */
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

/** A runnable file as the grouping sees it. */
function groupable(item: TransferItem): FileResource[] {
  return item.selection.kind === 'file' ? [item.selection.file] : []
}

function pinnedOf(items: readonly TransferItem[]): number {
  const files = items.flatMap(groupable)
  if (!files.length) return 0
  return forecastBlocks(
    files.map((file) => ({ id: file.id, path: file.path, size: file.size })),
    BIN_LIMITS
  ).pinnedBytes
}

/**
 * The bytes a replaced copy holds, as the destination last described it.
 *
 * A saved replacement whose path the destination no longer lists frees nothing:
 * nobody can say what it held, and a guess here would let a run start on space it
 * will not have.
 */
function freedBy(
  item: TransferItem,
  observed: readonly ObservedDestinationFile[]
): number {
  const selection = item.selection
  if (selection.kind !== 'file') return 0
  const match = observed.find((file) => file.path === selection.file.path)
  if (!match || !Number.isFinite(match.size) || match.size <= 0) return 0
  const conflict = selection.conflict
  if (conflict?.action === 'overwrite-current')
    return conflict.observedId === match.id ? match.size : 0
  if (conflict?.action === 'replace-if-current') return match.size
  return 0
}

export function importFit(facts: {
  items: readonly TransferItem[]
  /** What the review's destination check found, with each copy's size. */
  observed: readonly ObservedDestinationFile[]
  account: DestinationAccount
  limits?: { maxBytes?: number; maxItems?: number }
}): ImportFit {
  const runnable = facts.items.filter(isRunnableItem)
  const freeing = runnable.filter(freesSpaceOnCommit)
  const adds = runnable.filter((item) => !freesSpaceOnCommit(item))
  const freedBytes = freeing.reduce(
    (total, item) => total + freedBy(item, facts.observed),
    0
  )
  // Replacements land first, so their blocks are pinned alongside the copies they
  // replace, and only what the adds need beyond that remains to be found.
  const neededBytes =
    pinnedOf(freeing) + Math.max(0, pinnedOf(adds) - freedBytes)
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

export type { Bin }
