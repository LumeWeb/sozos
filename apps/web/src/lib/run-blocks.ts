/**
 * The run's blocks, as a field of cells that capacity decides the scale of.
 *
 * A block is one slab's worth of payload: a packed upload pads its trailing
 * slab, so a bin of files costs `ceil(bytes / slabBytes)` blocks whether or not
 * the last one is full. The count is derived from the reviewed sizes, so it is known
 * before the first byte moves and does not change mid-run.
 *
 * A cell has two states, because a block does. It lights faintly when every part of
 * the block has been sent, and solidly when the bin is committed: one finalize pins
 * a bin's slabs, so confirmation arrives for the whole group at once and no cell may
 * claim a block the destination has not confirmed. A scaled cell follows the same
 * rule at its own grain: it needs every block it stands for, so it fills on the last
 * of them.
 *
 * Fewer cells than blocks keeps the information in the ratio, so a 4,800-block
 * import stays a picture someone can read.
 */

export interface BlockBin {
  /** Reviewed payload bytes, as the grouping computed them. */
  bytes: number
  /** Every member committed, so the bin's blocks are confirmed. */
  committed: boolean
}

export interface RunBlockField {
  /** Blocks the run costs, padding included. */
  total: number
  /** Blocks whose bin the destination has confirmed. */
  lit: number
  /** Blocks the commit in flight has put on the wire, never more than it holds. */
  sent: number
  /** Blocks one cell stands for; 1 when there is room for a cell each. */
  perCell: number
  /** Cells to draw. The last one may stand for fewer blocks than `perCell`. */
  cells: number
  /** Which of those cells are confirmed, counting left to right. */
  filled: number
  /** How many of those cells are sent and waiting for the commit. */
  sentCells: number
}

export function blocksOfBin(bin: BlockBin, slabBytes: number): number {
  if (!(slabBytes > 0)) return 0
  if (!Number.isFinite(bin.bytes) || bin.bytes <= 0) return 1
  return Math.max(1, Math.ceil(bin.bytes / slabBytes))
}

/**
 * The field for a run, given how many cells fit.
 *
 * `capacity` is cells, not pixels: the caller measures its own box, because only
 * it knows the type and the gap. A capacity of zero draws nothing.
 */
export function runBlockField(
  bins: readonly BlockBin[],
  options: {
    slabBytes: number
    capacity: number
    /** Blocks the commit in flight has sent. Absent when nothing is sending. */
    sent?: number
  }
): RunBlockField {
  const perBin = bins.map((bin) => blocksOfBin(bin, options.slabBytes))
  const total = perBin.reduce((sum, blocks) => sum + blocks, 0)
  const lit = perBin.reduce(
    (sum, blocks, index) => (bins[index]?.committed ? sum + blocks : sum),
    0
  )
  // What is left of the group is what can still be in flight, so a report from a
  // commit that has already been confirmed cannot add cells to a finished strip.
  const sent = Math.min(
    Math.max(0, Math.floor(options.sent ?? 0)),
    Math.max(0, total - lit)
  )
  const capacity = Math.max(0, Math.floor(options.capacity))
  if (total === 0 || capacity === 0)
    return { total, lit, sent, perCell: 1, cells: 0, filled: 0, sentCells: 0 }
  const perCell = Math.max(1, Math.ceil(total / capacity))
  return {
    total,
    lit,
    sent,
    perCell,
    cells: Math.ceil(total / perCell),
    // Whole cells only: a cell standing for eighty blocks is not 60% full
    // because 48 of them landed.
    filled: Math.floor(lit / perCell),
    sentCells: Math.floor(sent / perCell)
  }
}

/** How the scale is written beside the field, or nothing when it needs no words. */
export function blockScaleNote(field: RunBlockField): string | null {
  if (field.perCell <= 1) return null
  return `1 cell = ${field.perCell} blocks · scale 1:${field.perCell}`
}
