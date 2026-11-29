/**
 * A block drawn as cells, and the arithmetic behind them.
 *
 * The parts a write session reports are the finest measurement the app has about
 * a block: `parts` of `totalParts`, the same numbers the row prints. A bar
 * turns them into one length, and shards do not arrive in index order, so a bar
 * that fills left to right describes a process the write does not have.
 *
 * A block is thirty cells filled in the order its parts arrive, and that order
 * is scrambled from a seed, so a picture someone is already reading does not
 * change shape on its own. Every function here is
 * pure, so a test can check the geometry without a browser.
 */

/** A full block is thirty cells: six across, five down. */
export const BLOCK_CELLS = 30

/**
 * A stable scramble of `0…cells-1`, seeded by the block.
 *
 * A 32-bit LCG would lose precision in `s * 1103515245`, so the multiply is done
 * in `Math.imul`: the same generator, in integer arithmetic that stays exact.
 * `Math.imul` hands back a *signed* integer, so the modulo is taken of the
 * unsigned reading: a negative state gives a negative swap index, and the swap
 * then overwrites cells.
 */
export function cellOrder(seed: number, cells: number): number[] {
  const order = Array.from({ length: cells }, (_, index) => index)
  let state = (Math.imul(seed, 2654435761) >>> 0) % 4294967296
  for (let i = cells - 1; i > 0; i--) {
    state = ((Math.imul(state, 1103515245) + 12345) >>> 0) % 2147483648
    const j = state % (i + 1)
    ;[order[i], order[j]] = [order[j]!, order[i]!]
  }
  return order
}

/** A seed for a name, so the same block always fills the same way. */
export function seedOf(name: string): number {
  let hash = 2166136261
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

/**
 * How many cells this block gets: one per part, up to a full tile.
 *
 * A block with fewer parts than cells fills fewer cells. The rest are not
 * drawn at all, because a cell that exists but cannot be reached would be a
 * part that does not exist. A block with more parts than cells gives each cell
 * several parts, and a cell lights only when every part it stands for is done:
 * half a cell would claim something about parts that is not true of any of them.
 */
export function slotsFor(totalParts: number): number {
  return Math.max(0, Math.min(Math.trunc(totalParts), BLOCK_CELLS))
}

/** The cells that are lit, given the parts the destination has reported. */
export function litCells(
  parts: number,
  totalParts: number,
  seed: number
): Set<number> {
  const slots = slotsFor(totalParts)
  if (slots === 0) return new Set()
  const whole = Math.max(0, Math.min(Math.trunc(parts), Math.trunc(totalParts)))
  // Parts per cell is `totalParts / slots`; the floor of whole cells is how much
  // of the block is safely claimed. A full block lights every cell even when the
  // division does not come out even.
  const lit =
    whole >= Math.trunc(totalParts)
      ? slots
      : Math.floor((whole * slots) / Math.trunc(totalParts))
  return new Set(cellOrder(seed, slots).slice(0, lit))
}

/**
 * What one cell stands for, when it stands for more than a part.
 *
 * A block of 750 parts across thirty cells is drawn 29/30 when 737 have
 * arrived, so the tile is nearly full while the count beside it is not. Without
 * the ratio written down, "nearly full" and "737 of 750" look like they
 * disagree. Empty when a cell is a part, because a ratio of one is not news.
 */
export function cellScaleNote(totalParts: number): string {
  const cells = slotsFor(totalParts)
  if (cells === 0) return ''
  const perCell = Math.ceil(totalParts / cells)
  return perCell > 1 ? `1 cell = ${perCell} parts` : ''
}
