import { expect, it } from 'vitest'
import { commitPeakBytes } from '@sozos/sia-storage'
import { commitFitsInThisEnvironment, probeCommit } from '@/lib/commit-probe'

/**
 * The probe answers a question about the allocator, so the test asks it small.
 *
 * A mebibyte is enough to prove the shape: the span is committed, the answer
 * carries its size, and an impossible request is refused on arithmetic, which is a
 * different answer from a starved device.
 */

it('holds the span it was asked for and says how big it was', () => {
  const probe = probeCommit(1024 * 1024)
  expect(probe.fits).toBe(true)
  expect(probe.bytes).toBe(1024 * 1024)
  expect(probe.ms).toBeGreaterThanOrEqual(0)
})

it('asks for one commit by default, because that is what a copy needs', () => {
  expect(commitPeakBytes(1)).toBe(2 * 120 * 1024 * 1024)
  const probe = probeCommit()
  expect(probe.bytes).toBe(commitPeakBytes(1))
})

it('refuses a span no linear memory can address, without calling the device small', () => {
  const probe = probeCommit(5 * 1024 ** 3)
  expect(probe.fits).toBe(false)
  expect(probe.bytes).toBe(5 * 1024 ** 3)
})

it('asks the allocator only where the budget cannot answer', () => {
  const asked: number[] = []
  const probe = (bytes: number) => {
    asked.push(bytes)
    return { bytes, fits: false, ms: 1 }
  }
  const phone = {
    cores: 4,
    memoryBytes: 2 * 1024 ** 3,
    saveData: false,
    visible: true
  }
  const desktop = {
    cores: 8,
    memoryBytes: 16 * 1024 ** 3,
    saveData: false,
    visible: true
  }

  // Two gibibytes is the floor, so the budget and a commit are the same number
  // and only the allocator can say whether it is really there.
  expect(commitFitsInThisEnvironment(phone, probe)).toBe(false)
  expect(asked).toEqual([commitPeakBytes(1)])

  // Sixteen gibibytes buys more than a commit, so there is nothing to ask.
  expect(commitFitsInThisEnvironment(desktop, probe)).toBe(true)
  expect(asked).toEqual([commitPeakBytes(1)])

  // A browser that will not report memory is the floor case too: the guess is
  // one commit, and the guess gets checked.
  const { memoryBytes: _reported, ...silent } = phone
  expect(commitFitsInThisEnvironment(silent, probe)).toBe(false)
  expect(asked).toEqual([commitPeakBytes(1), commitPeakBytes(1)])
})
