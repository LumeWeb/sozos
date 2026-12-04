import { getLogger } from '@logtape/logtape'
import {
  laneBudget,
  readDeviceSignals,
  type DeviceSignals,
  type LaneBudget
} from '@sozos/contracts'
import { ONE_COMMIT_BYTES, SIA_SLAB_BYTES } from '@sozos/sia-storage'
import { probeCommit } from './commit-probe'

/**
 * The commits and slab buffers this device may run at once.
 *
 * A Sia commit holds the slab set it is filling plus the one uploading, and a set
 * is 120 MiB of shard buffers, so the rail count is a memory question that
 * `@sozos/contracts` answers from what the browser reports. The run dispatches
 * bins onto these rails and the destination writer opens one commit per rail, so
 * both read this answer instead of deriving their own.
 */

/** Two commits: what a second rail costs, and what the ceiling is sized for. */
const TWO_COMMITS = 2 * ONE_COMMIT_BYTES

export function transferLanes(
  signals: DeviceSignals = readDeviceSignals(),
  fits: () => boolean = () => probeCommit(TWO_COMMITS).fits
): LaneBudget {
  // Every Safari and every Firefox reports no memory at all, and the budget reads
  // that silence as a small device. The allocator is the one other thing that can
  // answer, so it is asked for two commits before the app settles for one: a floor
  // is only raised to what the bytes were just shown to hold.
  const measured =
    signals.memoryBytes === undefined && fits() ? TWO_COMMITS : undefined
  return laneBudget(signals, {
    slabBytes: SIA_SLAB_BYTES,
    ...(measured === undefined ? {} : { floorBytes: measured })
  })
}

const log = getLogger(['sozos', 'app', 'run'])

let settled: LaneBudget | undefined
/** The answer for this device, measured once and kept for the run. */
export function deviceLanes(): LaneBudget {
  if (!settled) {
    settled = transferLanes()
    const reported = readDeviceSignals().memoryBytes !== undefined
    // One line per page load: the rail count is why a run is slow, and a browser
    // that reports no memory is why the answer came from the allocator instead.
    log.info(
      'this device runs {rails} commits at once, {uploadSlabs} slab buffers each',
      {
        rails: settled.rails,
        uploadSlabs: settled.uploadSlabs,
        cpuLanes: settled.cpuLanes,
        totalBytes: settled.totalBytes,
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
  return settled?.rails ?? 1
}

/** Forgets the measured answer, so the next read measures again. */
export function resetDeviceLanes(): void {
  settled = undefined
}
