import { expect, it } from 'vitest'
import { SIA_OPTIMAL_DATA_BYTES } from '@sozos/sia-storage'
import { forecastBlocks } from '@/lib/block-forecast'

it('forecasts nothing for nothing', () => {
  expect(forecastBlocks([])).toEqual({
    groups: 0,
    slabs: 0,
    pinnedBytes: 0,
    paddingBytes: 0,
    paddingPercent: 0
  })
})

it('counts the blocks small files share and the padding they leave', () => {
  const items = Array.from({ length: 2_000 }, (_, index) => ({
    id: `p${index}`,
    path: `/photo-${String(index).padStart(4, '0')}.jpg`,
    size: 19_000
  }))
  const forecast = forecastBlocks(items)
  // 38 MB of files would fit one 40 MiB block, but the 1,024-item cap splits
  // them into two commits: two blocks, where a 256 cap costs eight.
  expect(forecast.slabs).toBe(2)
  expect(forecast.pinnedBytes).toBe(SIA_OPTIMAL_DATA_BYTES * 2)
  expect(forecast.paddingBytes).toBe(SIA_OPTIMAL_DATA_BYTES * 2 - 38_000_000)
  expect(forecast.paddingPercent).toBeGreaterThan(0)
})

it('matches the simulation where blocks cannot be shared', () => {
  const items = Array.from({ length: 300 }, (_, index) => ({
    id: `v${index}`,
    path: `/video-${index}.mp4`,
    size: 30 * 1024 * 1024
  }))
  const forecast = forecastBlocks(items)
  // 300 × 30 MB: five fit a four-slab commit (157 MB), so 60 commits of four
  // slabs each. Rounding is per commit, so the figure is 240.
  expect(forecast.slabs).toBe(240)
  expect(forecast.paddingPercent).toBe(6)
})
