import { expect, it } from 'vitest'
import { blockScaleNote, blocksOfBin, runBlockField } from '@/lib/run-blocks'

/**
 * The claims the block field makes, as arithmetic.
 *
 * Three of them are contracts. A bin's blocks are the padded slab count, so the
 * picture matches the quota the import spends. A cell lights on a commit, so the
 * field shows what the destination confirmed. And the ratio is stated, so a scaled
 * cell reads as a measurement.
 */

const SLAB = 40

it('counts a padded trailing slab, because the quota does', () => {
  expect(blocksOfBin({ bytes: 40, committed: false }, SLAB)).toBe(1)
  expect(blocksOfBin({ bytes: 41, committed: false }, SLAB)).toBe(2)
  expect(blocksOfBin({ bytes: 240, committed: false }, SLAB)).toBe(6)
  // A bin of a few bytes still costs a whole slab.
  expect(blocksOfBin({ bytes: 1, committed: false }, SLAB)).toBe(1)
})

it('draws one cell per block when the blocks fit', () => {
  const bins = [
    { bytes: 240, committed: true },
    { bytes: 40, committed: false },
    { bytes: 120, committed: false }
  ]
  const field = runBlockField(bins, { slabBytes: SLAB, capacity: 100 })
  expect(field.total).toBe(10)
  expect(field.lit).toBe(6)
  expect(field.perCell).toBe(1)
  expect(field.cells).toBe(10)
  expect(field.filled).toBe(6)
  expect(blockScaleNote(field)).toBeNull()
})

it('gives each cell several blocks past capacity, and says the ratio', () => {
  const bins = Array.from({ length: 87 }, () => ({
    bytes: SLAB,
    committed: false
  }))
  const field = runBlockField(bins, { slabBytes: SLAB, capacity: 20 })
  expect(field.total).toBe(87)
  expect(field.perCell).toBe(5)
  expect(field.cells).toBe(18)
  expect(blockScaleNote(field)).toBe('1 cell = 5 blocks · scale 1:5')
})

it('fills a scaled cell only when every block it stands for has committed', () => {
  const bins = Array.from({ length: 10 }, (_, index) => ({
    bytes: SLAB,
    committed: index < 3
  }))
  // Ten blocks into four cells: three blocks each, and three committed does not
  // make a cell: the fourth would claim a block nobody confirmed.
  const field = runBlockField(bins, { slabBytes: SLAB, capacity: 4 })
  expect(field.perCell).toBe(3)
  expect(field.cells).toBe(4)
  expect(field.filled).toBe(1)
})

it('counts a bin whole: its blocks commit together or not at all', () => {
  const committed = runBlockField([{ bytes: 240, committed: true }], {
    slabBytes: SLAB,
    capacity: 10
  })
  const pending = runBlockField([{ bytes: 240, committed: false }], {
    slabBytes: SLAB,
    capacity: 10
  })
  expect([committed.total, committed.lit]).toEqual([6, 6])
  expect([pending.total, pending.lit]).toEqual([6, 0])
})

it('lights the blocks a commit has sent, before it is confirmed', () => {
  // A group of 26 blocks with 12 of them on the wire: the strip moves, and the
  // committed count stays zero until the finalize answers.
  const field = runBlockField([{ bytes: SLAB * 26, committed: false }], {
    slabBytes: SLAB,
    capacity: 100,
    sent: 12
  })
  expect([field.total, field.lit, field.sent]).toEqual([26, 0, 12])
  expect([field.filled, field.sentCells]).toEqual([0, 12])
})

it('counts a sent block but never more than the group holds', () => {
  const field = runBlockField([{ bytes: SLAB * 3, committed: false }], {
    slabBytes: SLAB,
    capacity: 100,
    sent: 9
  })
  expect(field.sent).toBe(3)
  expect(field.sentCells).toBe(3)
})

it('gives a committed group no sent cells to show', () => {
  // The commit is the end of the send: a confirmed block is lit, not in flight.
  const field = runBlockField([{ bytes: SLAB * 4, committed: true }], {
    slabBytes: SLAB,
    capacity: 100,
    sent: 4
  })
  expect([field.filled, field.sentCells]).toEqual([4, 0])
})

it('scales a sent cell the way it scales a committed one', () => {
  // Two blocks to a cell: one sent block is not half a cell, it is nothing yet.
  const field = runBlockField([{ bytes: SLAB * 8, committed: false }], {
    slabBytes: SLAB,
    capacity: 4,
    sent: 3
  })
  expect(field.perCell).toBe(2)
  expect(field.sentCells).toBe(1)
})

it('draws nothing rather than dividing by an empty box', () => {
  const field = runBlockField([{ bytes: 40, committed: false }], {
    slabBytes: SLAB,
    capacity: 0
  })
  expect(field.cells).toBe(0)
  expect(field.filled).toBe(0)
  expect(runBlockField([], { slabBytes: SLAB, capacity: 10 }).total).toBe(0)
})
