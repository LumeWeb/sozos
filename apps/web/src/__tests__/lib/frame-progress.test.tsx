import { describe, expect, it, vi } from 'vitest'
import { frameProgress } from '@/lib/frame-progress'

describe('progress at the rate a screen can draw it', () => {
  it('reports the newest count once per frame, not once per file', async () => {
    const seen: number[] = []
    const report = frameProgress((count) => seen.push(count))
    for (let count = 1; count <= 1_000; count += 1) report(count)
    // Nothing is drawn before the frame that would show it.
    expect(seen).toEqual([])
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
    expect(seen).toEqual([1_000])
  })

  it('reports again in the next frame while the walk is still going', async () => {
    const seen: number[] = []
    const report = frameProgress((count) => seen.push(count))
    report(10)
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
    report(20)
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
    expect(seen).toEqual([10, 20])
  })

  it('cancels a report that is no longer wanted', async () => {
    const seen = vi.fn()
    const report = frameProgress(seen)
    report(5)
    report.cancel()
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
    expect(seen).not.toHaveBeenCalled()
  })
})
