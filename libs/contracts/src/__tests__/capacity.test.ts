import { describe, expect, it } from 'vitest'
import {
  bufferBudget,
  laneBudget,
  readDeviceSignals,
  type DeviceSignals,
  type LaneGeometry
} from '../capacity'

const GIB = 1024 ** 3
/**
 * Sia's costs: 4 MiB across 30 shards is one 120 MiB slab, 10 of them payload.
 *
 * The rail cap is not a Sia cost, so it stays the default the app is given; a test
 * that pins it says so at its own call site.
 */
const SIA: LaneGeometry = {
  slabBytes: 4 * 1024 ** 2 * 30,
  maxSlabs: 5,
  ceilingBytes: 904 * 1024 ** 2
}
/** One commit: the set being filled plus the one uploading. */
const COMMIT = 2 * SIA.slabBytes
const slab = SIA.slabBytes
const commitPeak = (slabs: number) => (slabs + 1) * slab

function device(memoryGB?: number, cores = 8): DeviceSignals {
  return {
    cores,
    ...(memoryGB === undefined ? {} : { memoryBytes: memoryGB * GIB }),
    saveData: false,
    visible: true
  }
}

/**
 * The readings the arithmetic is stated against, named for what the sensor
 * reports. Chrome's `deviceMemory` is a power of two capped at 8, so the larger
 * rows cover arithmetic beyond any value a browser reports. They stay because
 * `laneBudget` takes bytes, and a host that reports more needs no code change.
 */
const profiles = [
  ['2 GiB reported', device(2, 2)],
  ['4 GiB reported', device(4, 4)],
  ['8 GiB reported', device(8, 8)],
  ['16 GiB supplied', device(16, 12)],
  ['32 GiB supplied', device(32, 16)],
  ['128 GiB supplied', device(128, 32)],
  ['memory unknown', device(undefined, 6)]
] as const

describe('what the device allows', () => {
  it('reports the rail count each device can actually afford', () => {
    // A machine that reports 8 GiB can hold two commits, a desktop three, and a
    // phone one; nothing may claim a commit it cannot hold.
    expect(
      profiles.map(([name, signals]) => [name, laneBudget(signals, SIA).rails])
    ).toEqual([
      ['2 GiB reported', 1],
      ['4 GiB reported', 1],
      ['8 GiB reported', 2],
      ['16 GiB supplied', 3],
      ['32 GiB supplied', 3],
      ['128 GiB supplied', 3],
      ['memory unknown', 1]
    ])
  })

  it('never reserves more than the budget when one commit fits at all', () => {
    // The invariant: rails × (buffered + 1) slabs ≤ budget. A device whose
    // budget cannot hold a single commit is exempt by arithmetic, not by choice,
    // and says so through `overBudget`.
    for (const [name, signals] of profiles) {
      const budget = laneBudget(signals, SIA)
      const reserve = budget.rails * commitPeak(budget.uploadSlabs)
      if (budget.overBudget)
        expect(reserve, name).toBeGreaterThan(budget.totalBytes)
      else expect(reserve, name).toBeLessThanOrEqual(budget.totalBytes)
    }
  })

  it('never promises less than one commit, however little memory is reported', () => {
    // The floor is one commit: a device that reports one gibibyte gets a budget
    // that fits one commit, and the plan it produces stays within the budget.
    for (const gib of [1, 2]) {
      const budget = laneBudget(device(gib), SIA)
      expect(bufferBudget(device(gib), SIA), `${gib} GiB`).toBe(COMMIT)
      expect(budget.overBudget, `${gib} GiB`).toBe(false)
      expect(budget.rails).toBe(1)
    }
    // Four gibibytes pays a little over one commit, which is still one rail.
    const four = laneBudget(device(4), SIA)
    expect(bufferBudget(device(4), SIA)).toBeGreaterThan(COMMIT)
    expect([four.rails, four.overBudget]).toEqual([1, false])
  })

  it('still says so when a caller asks for less than a commit', () => {
    // The floor is a default: a geometry that pins it below a commit produces a plan
    // the budget cannot cover, and the flag is how that reads.
    const starved = { ...SIA, floorBytes: 96 * 1024 ** 2 }
    expect(laneBudget(device(1), starved).overBudget).toBe(true)
  })

  it('spends the same bytes on commits rather than on one deep buffer', () => {
    // On a 16 GB machine both choices take 720 MiB: two commits with two buffered
    // slabs each, or one commit with five. The second saves no memory; it
    // pipelines inside one commit.
    const two = laneBudget(device(16), SIA)
    const one = laneBudget(device(16), { ...SIA, maxRails: 1 })
    expect([two.rails, two.uploadSlabs]).toEqual([3, 1])
    expect([one.rails, one.uploadSlabs]).toEqual([1, 5])
    expect(two.rails * commitPeak(two.uploadSlabs)).toBe(
      one.rails * commitPeak(one.uploadSlabs)
    )

    // At the ceiling both choices take the same 720 MiB, and the serial one is
    // capped by the depth the destination holds, so a second rail adds throughput
    // without a buffer.
    const atCeiling = laneBudget(device(32), SIA)
    const serialAtCeiling = laneBudget(device(32), { ...SIA, maxRails: 1 })
    expect([atCeiling.rails, atCeiling.uploadSlabs]).toEqual([3, 1])
    expect([serialAtCeiling.rails, serialAtCeiling.uploadSlabs]).toEqual([1, 5])
    expect(
      serialAtCeiling.rails * commitPeak(serialAtCeiling.uploadSlabs)
    ).toBe(atCeiling.rails * commitPeak(atCeiling.uploadSlabs))
  })

  it('never buffers more slabs than the destination will hold', () => {
    for (const [, signals] of profiles)
      expect(laneBudget(signals, SIA).uploadSlabs).toBeLessThanOrEqual(5)
    // With one commit the depth is the whole budget, so the destination's own cap
    // is what stops it.
    expect(
      laneBudget(device(128), { ...SIA, maxSlabs: 2, maxRails: 1 }).uploadSlabs
    ).toBe(2)
  })

  it('follows the destination cost, not a fixed lane count', () => {
    // A smaller slab on the same device allows more rails, up to the cap.
    const cheap = { ...SIA, slabBytes: 12 * 1024 ** 2 }
    expect(laneBudget(device(4), cheap).rails).toBe(3)
    expect(laneBudget(device(4), SIA).rails).toBe(1)
  })
})

describe('buffer budget', () => {
  it('stays between one commit and the ceiling', () => {
    for (const [, signals] of profiles) {
      const budget = bufferBudget(signals, SIA)
      expect(budget, 'floor').toBeGreaterThanOrEqual(COMMIT)
      expect(budget, 'ceiling').toBeLessThanOrEqual(SIA.ceilingBytes!)
    }
  })

  it("keeps an owner's ceiling below one commit, and says the plan cannot fit", () => {
    const capped = { ...SIA, ceilingBytes: 200 * 1024 ** 2 }
    expect(bufferBudget(device(128), capped)).toBe(200 * 1024 ** 2)
    const budget = laneBudget(device(128), capped)
    expect(budget.totalBytes).toBe(200 * 1024 ** 2)
    expect(budget.overBudget).toBe(true)
  })

  it('grows with memory and then stops at the ceiling', () => {
    const sizes = [1, 2, 4, 8, 16, 32, 64, 128]
    const budgets = sizes.map((gb) => bufferBudget(device(gb), SIA))
    for (let index = 1; index < budgets.length; index++)
      expect(budgets[index]!).toBeGreaterThanOrEqual(budgets[index - 1]!)
    expect(bufferBudget(device(128), SIA)).toBe(SIA.ceilingBytes)
  })

  it('treats a device that will not say how much memory it has as a small one', () => {
    expect(bufferBudget(device(undefined), SIA)).toBe(
      bufferBudget(device(4), SIA)
    )
  })
})

describe('preview lanes', () => {
  it('leaves a core for the page and stops at four', () => {
    expect(laneBudget(device(8, 2), SIA).cpuLanes).toBe(1)
    expect(laneBudget(device(8, 6), SIA).cpuLanes).toBe(4)
    expect(laneBudget(device(8, 32), SIA).cpuLanes).toBe(4)
  })

  it('goes to one lane when the person asked to save data or the tab is hidden', () => {
    const many = device(32, 16)
    expect(laneBudget({ ...many, saveData: true }, SIA).cpuLanes).toBe(1)
    expect(laneBudget({ ...many, visible: false }, SIA).cpuLanes).toBe(1)
    expect(laneBudget(many, SIA).cpuLanes).toBe(4)
  })
})

describe('reading the host', () => {
  it('treats a refused answer as unknown rather than as zero', () => {
    const signals = readDeviceSignals({})
    expect(signals.cores).toBe(1)
    expect(signals.memoryBytes).toBeUndefined()
    expect(signals.saveData).toBe(false)
    expect(signals.visible).toBe(true)
  })

  it('ignores nonsense instead of deriving nonsense lanes from it', () => {
    const signals = readDeviceSignals({
      navigator: { hardwareConcurrency: 0, deviceMemory: 0 }
    })
    expect(signals.cores).toBe(1)
    expect(signals.memoryBytes).toBeUndefined()
    expect(laneBudget(signals, SIA).rails).toBe(1)
  })

  it('reads cores, memory, save-data and visibility as reported', () => {
    expect(
      readDeviceSignals({
        navigator: {
          hardwareConcurrency: 8,
          deviceMemory: 16,
          connection: { saveData: true }
        },
        document: { visibilityState: 'hidden' }
      })
    ).toEqual({
      cores: 8,
      memoryBytes: 16 * GIB,
      saveData: true,
      visible: false
    })
  })
})
