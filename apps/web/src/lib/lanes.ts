import { getLogger } from '@logtape/logtape'
import {
  commitPeakBytes,
  readDeviceSignals,
  SLAB_BYTES,
  writeBudget,
  type DeviceSignals,
  type WriteBudget
} from '@lumeweb/sia-upload-pool'
import { probeCommit } from './commit-probe'

/**
 * The commits and slab buffers this device may run at once, plus the lanes local
 * work may use.
 *
 * A Sia commit holds the slab set it is filling plus the one uploading, and a set
 * is 120 MiB of shard buffers, so the commit count is a memory question that
 * `@lumeweb/sia-upload-pool` answers from what the browser reports. The run
 * dispatches bins onto those commits and the destination writer opens one upload
 * per commit, so both read this answer instead of deriving their own.
 */

/** Two commits: what a second commit costs, and what the ceiling is sized for. */
const TWO_COMMITS = 2 * commitPeakBytes(1)

/**
 * Concurrent preview/decode lanes.
 *
 * A preview is local CPU work — decoding an image and scaling it — so it is a core
 * count rather than a byte budget, which is why the write budget has no opinion on
 * it. One core stays with the page, the count stops at four, and a person who
 * asked to save data or a hidden tab gets a single lane.
 */
const MAX_CPU_LANES = 4

export interface TransferLanes extends WriteBudget {
  /** Concurrent preview/decode lanes, which the write budget does not answer. */
  cpuLanes: number
}

function cpuLanes(signals: DeviceSignals): number {
  if (signals.saveData || !signals.visible) return 1
  return Math.max(1, Math.min(signals.cores - 1, MAX_CPU_LANES))
}

export function transferLanes(
  signals: DeviceSignals = readDeviceSignals(),
  fits: () => boolean = () => probeCommit(TWO_COMMITS).fits
): TransferLanes {
  // Every Safari and every Firefox reports no memory at all, and the budget reads
  // that silence as a small device. The allocator is the one other thing that can
  // answer, so it is asked for two commits before the app settles for one: a floor
  // is only raised to what the bytes were just shown to hold.
  const measured =
    signals.memoryBytes === undefined && fits() ? TWO_COMMITS : undefined
  return {
    ...writeBudget(signals, {
      slabBytes: SLAB_BYTES,
      ...(measured === undefined ? {} : { floorBytes: measured })
    }),
    cpuLanes: cpuLanes(signals)
  }
}

const log = getLogger(['sozos', 'app', 'run'])

let settled: TransferLanes | undefined
/** The answer for this device, measured once and kept for the run. */
export function deviceLanes(): TransferLanes {
  if (!settled) {
    settled = transferLanes()
    const reported = readDeviceSignals().memoryBytes !== undefined
    // One line per page load: the commit count is why a run is slow, and a browser
    // that reports no memory is why the answer came from the allocator instead.
    log.info(
      'this device runs {commits} commits at once, {slabDepth} slab buffers each',
      {
        commits: settled.commits,
        slabDepth: settled.slabDepth,
        cpuLanes: settled.cpuLanes,
        bufferBytes: settled.bufferBytes,
        overBudget: settled.overBudget,
        memory: reported ? 'reported' : 'unreported'
      }
    )
  }
  return settled
}

/**
 * How many commits the run keeps in flight, for a caller that must not measure.
 *
 * The destination session asks `deviceLanes` when it opens, so a review that runs
 * after it reads the same answer. Before that the answer is one commit, which
 * under-counts the overlap rather than over-counting it.
 */
export function railsInFlight(): number {
  return settled?.commits ?? 1
}

/** Forgets the measured answer, so the next read measures again. */
export function resetDeviceLanes(): void {
  settled = undefined
}
