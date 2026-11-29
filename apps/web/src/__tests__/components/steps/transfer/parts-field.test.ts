import { expect, it } from 'vitest'
import {
  BLOCK_CELLS,
  cellOrder,
  cellScaleNote,
  litCells,
  seedOf,
  slotsFor
} from '@/components/steps/transfer/parts-field'

/**
 * The claims the picture makes, as arithmetic.
 *
 * Three of them are contracts: the order is a function
 * of the seed (nothing reshuffles under the reader), a cell never lights before
 * every part it stands for is done (the picture never gets ahead of the write),
 * and a block with fewer parts than a tile draws fewer cells (nothing is drawn
 * that cannot be reached).
 */

it('fills in the same order every time it is asked', () => {
  const seed = seedOf('/synthetic/file-a.bin')
  expect(cellOrder(seed, BLOCK_CELLS)).toEqual(cellOrder(seed, BLOCK_CELLS))
  // …and a different block fills differently, or the scramble is decoration.
  expect(cellOrder(seedOf('/a'), BLOCK_CELLS)).not.toEqual(
    cellOrder(seedOf('/b'), BLOCK_CELLS)
  )
})

it('is a permutation: every cell appears exactly once', () => {
  const order = cellOrder(seedOf('any block'), BLOCK_CELLS)
  expect(order.length).toBe(BLOCK_CELLS)
  expect(new Set(order).size).toBe(BLOCK_CELLS)
  expect(Math.min(...order)).toBe(0)
  expect(Math.max(...order)).toBe(BLOCK_CELLS - 1)
})

it('lights nothing before a part arrives, and everything when the block is done', () => {
  const seed = seedOf('block')
  expect(litCells(0, 30, seed).size).toBe(0)
  expect(litCells(30, 30, seed).size).toBe(30)
  expect(litCells(31, 30, seed).size).toBe(30)
})

it('never claims more parts than have arrived', () => {
  const seed = seedOf('block')
  let previous = 0
  for (let parts = 0; parts <= 30; parts++) {
    const size = litCells(parts, 30, seed).size
    expect(size).toBeGreaterThanOrEqual(previous)
    // One part is one cell when the two counts are equal, so the picture is the
    // count and not a rounded-down cousin of it.
    expect(size).toBe(parts)
    previous = size
  }
})

it('gives a cell several parts only when there are more parts than cells', () => {
  const seed = seedOf('block')
  // 120 parts over 30 cells: a quarter of the block is a quarter of the tile,
  // and no cell lights for part 29 of 120.
  expect(litCells(29, 120, seed).size).toBe(7)
  expect(litCells(30, 120, seed).size).toBe(7)
  expect(litCells(1, 120, seed).size).toBe(0)
  expect(litCells(120, 120, seed).size).toBe(30)
})

it('draws one cell per part when the block has fewer parts than a tile', () => {
  expect(slotsFor(4)).toBe(4)
  expect(slotsFor(30)).toBe(30)
  expect(slotsFor(120)).toBe(30)
  // A block nobody has measured draws nothing.
  expect(slotsFor(0)).toBe(0)
  expect(litCells(0, 0, seedOf('x')).size).toBe(0)
})

it('says what a cell stands for, and only when it stands for more than one', () => {
  // 750 parts across thirty cells: 737 arriving leaves twenty-nine cells lit, so
  // the ratio is the legend that stops "nearly full" reading as a contradiction.
  expect(cellScaleNote(750)).toBe('1 cell = 25 parts')
  expect(cellScaleNote(30)).toBe('')
  expect(cellScaleNote(0)).toBe('')
})
