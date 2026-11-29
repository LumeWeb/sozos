import { expect, it } from 'vitest'
import {
  DATA_SHARDS,
  PARITY_SHARDS,
  SECTOR_BYTES,
  SIA_OPTIMAL_DATA_BYTES,
  SIA_SLAB_BYTES,
  TOTAL_SHARDS,
  uploadPeakBytes
} from '../geometry'

const MIB = 1024 * 1024

it('carries 40 MiB of payload in a 120 MiB slab', () => {
  expect(SECTOR_BYTES).toBe(4 * MIB)
  expect(TOTAL_SHARDS).toBe(DATA_SHARDS + PARITY_SHARDS)
  expect(SIA_OPTIMAL_DATA_BYTES).toBe(40 * MIB)
  expect(SIA_SLAB_BYTES).toBe(120 * MIB)
  // The byte math the budget rests on, stated where the constants are.
  expect(SIA_OPTIMAL_DATA_BYTES).toBe(SECTOR_BYTES * DATA_SHARDS)
  expect(SIA_SLAB_BYTES).toBe(SECTOR_BYTES * TOTAL_SHARDS)
})

it('reserves two slabs of headroom above the buffered ones', () => {
  // Encoding and pinning of earlier slabs overlap the next slab filling, so an
  // upload peaks at (buffered + 2) slabs: the SDK app's own ceiling.
  expect(uploadPeakBytes(1)).toBe(2 * SIA_SLAB_BYTES)
  expect(uploadPeakBytes(5)).toBe(6 * SIA_SLAB_BYTES)
  // A nonsense request cannot reserve less than one slab.
  expect(uploadPeakBytes(0)).toBe(2 * SIA_SLAB_BYTES)
  expect(uploadPeakBytes(2.9)).toBe(3 * SIA_SLAB_BYTES)
})
