import { useEffect, useRef, useState } from 'react'
import type {
  SendingProgress,
  TransferItem,
  TransferProgress
} from '@sozos/contracts'

/**
 * What the destination says it is doing, per block, and how long for.
 *
 * One rail means one block; two rails mean two, each with its own parts and its
 * own clock, so a block's bar cannot borrow the other block's numbers. Shard
 * callbacks can be seconds apart on a slow link, and a number that never moves
 * reads as a hung screen, so elapsed time ticks locally between reports.
 */

/** Every block in flight, and which item belongs to which. */
export function blocksOf(
  progress: TransferProgress | null,
  items: readonly TransferItem[]
): { blocks: SendingProgress[]; blockOf: Map<string, SendingProgress> } {
  const blocks =
    progress?.sendingBlocks ?? (progress?.sending ? [progress.sending] : [])
  const blockOf = new Map<string, SendingProgress>()
  for (const block of blocks) {
    if (block.itemIds?.length)
      for (const id of block.itemIds) blockOf.set(id, block)
    // An older observation names no members; with one file on screen, that file is it.
    else if (items.length === 1 && items[0]) blockOf.set(items[0].id, block)
  }
  return { blocks: [...blocks], blockOf }
}

/**
 * What names a block between reports.
 *
 * The parts and bytes it was sized with, and the first member it carries, are what
 * a report repeats until the block itself changes.
 */
function blockKey(block: SendingProgress): string {
  return `${block.totalParts}:${block.totalBytes}:${block.itemIds?.[0] ?? ''}`
}

/** Milliseconds as a person reads them: a step's own length. */
export function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

export interface SendingBlocks {
  /** The bar's number for this block, never going backwards mid-commit. */
  percentFor: (block: SendingProgress) => number
  /** "12 of 30 parts · 0:42", and the sealing step once every part is sent. */
  detailFor: (block: SendingProgress) => string
  /** A lone file's bar has no group header above it to say what is happening. */
  noteFor: (block: SendingProgress) => string
}

export function useSendingBlocks(
  blocks: readonly SendingProgress[],
  isExecuting: boolean
): SendingBlocks {
  const [tick, setTick] = useState(0)
  const seen = useRef(new Map<string, { at: number; elapsedMs: number }>())
  // The highest part count each block has reported. Parts only ever climb, so a lower
  // number is a re-render catching up, and a bar that steps backwards reads as lost
  // progress.
  const peak = useRef(
    new Map<string, { peak: number; parts: number; elapsed: number }>()
  )

  useEffect(() => {
    if (!blocks.length || !isExecuting) {
      if (!blocks.length) {
        peak.current.clear()
        seen.current.clear()
      }
      return
    }
    const live = new Set(blocks.map(blockKey))
    // Deleting during iteration is defined for a Map, and this prunes finished blocks.
    for (const each of peak.current.keys())
      if (!live.has(each)) peak.current.delete(each)
    for (const each of seen.current.keys())
      if (!live.has(each)) seen.current.delete(each)
    for (const block of blocks) {
      const each = blockKey(block)
      // The array is rebuilt on every render, so the same number arriving again is
      // this screen drawing, not the destination reporting: the clock keeps the
      // moment the number was first seen and goes on counting from it.
      const reported = seen.current.get(each)
      if (!reported || reported.elapsedMs !== block.elapsedMs)
        seen.current.set(each, { at: Date.now(), elapsedMs: block.elapsedMs })
      const previous = peak.current.get(each)
      // A new commit restarts its elapsed clock; that is how a new block is told
      // apart from the same block reporting again.
      const fresh = !previous || block.elapsedMs < previous.elapsed
      const raw = Math.round(
        (block.parts / Math.max(1, block.totalParts)) * 100
      )
      peak.current.set(each, {
        peak: fresh ? raw : Math.max(previous.peak, raw),
        parts: fresh ? block.parts : Math.max(previous.parts, block.parts),
        elapsed: block.elapsedMs
      })
    }
    const interval = setInterval(() => setTick((value) => value + 1), 1000)
    return () => clearInterval(interval)
    // The array identity is not a fact about a block; the loop above is idempotent
    // for a block that reported nothing new, so a render for another reason costs
    // one pass and moves no number.
  }, [blocks, isExecuting])

  const elapsedFor = (block: SendingProgress) => {
    // Between updates, add the wall-clock time this screen has been waiting since
    // the last number arrived. `tick` is the reason this recomputes.
    void tick
    const seenBlock = seen.current.get(blockKey(block))
    const live = seenBlock
      ? seenBlock.elapsedMs + Math.max(0, Date.now() - seenBlock.at)
      : block.elapsedMs
    const seconds = Math.max(0, Math.round(live / 1000))
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  }
  // The part count in words is the same number the bar draws, so the two cannot
  // disagree, and neither goes backwards mid-commit.
  const shownParts = (block: SendingProgress) => {
    const previous = peak.current.get(blockKey(block))
    const sameCommit = !!previous && block.elapsedMs >= previous.elapsed
    return sameCommit ? Math.max(previous.parts, block.parts) : block.parts
  }
  // Every part is uploaded before the block can be sealed, so the stage after
  // the last part is a different step with its own words.
  const sealing = (block: SendingProgress) =>
    shownParts(block) >= block.totalParts
  const detailFor = (block: SendingProgress) =>
    sealing(block)
      ? `All ${block.totalParts} parts sent · ${elapsedFor(block)} · sealing the block`
      : `${shownParts(block)} of ${block.totalParts} parts · ${elapsedFor(block)}`
  return {
    detailFor,
    noteFor: (block) =>
      sealing(block) ? detailFor(block) : `Sending to Sia: ${detailFor(block)}`,
    percentFor: (block) =>
      sealing(block)
        ? 100
        : Math.max(
            1,
            Math.min(
              99,
              Math.round(
                (shownParts(block) / Math.max(1, block.totalParts)) * 100
              )
            )
          )
  }
}
