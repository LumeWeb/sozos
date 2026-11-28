/**
 * How many transfers this device can run at once, and how deep each may buffer.
 *
 * Each figure comes from a sensor reading and a byte cost the destination pays.
 * Memory sets the limit: the destination buffers whole slabs, and one upload holds
 * `slabBytes` per buffered slab plus two more (the filled slab waiting its turn and
 * the one being filled). File size does not change that; concurrency multiplies
 * it. The rail count and the buffer depth both follow the byte budget, and CPU
 * count sets `cpuLanes` alone.
 */

/** What the host reports about itself. An absent field is unknown. */
export interface DeviceSignals {
  /** `navigator.hardwareConcurrency`, floored to at least 1. */
  cores: number
  /** `navigator.deviceMemory` in bytes. Coarse and rounded. */
  memoryBytes?: number
  /** `navigator.connection.saveData`: the person asked for less data use. */
  saveData: boolean
  /** `document.visibilityState === 'visible'`: a hidden tab should not run lanes. */
  visible: boolean
}

/** The destination's costs and limits, supplied by its owner. */
export interface LaneGeometry {
  /** Buffers one slab holds, every shard. Sia's 4 MiB × 30 = 120 MiB. */
  slabBytes: number
  /** Most slabs one upload will buffer. */
  maxSlabs?: number
  /** Most commits allowed in flight. The budget still decides how many fit. */
  maxRails?: number
  /** Share of total device memory available for buffers. */
  memoryShare?: number
  /** Where the arithmetic stops being meaningful on a small device. */
  floorBytes?: number
  /** Most bytes the buffers may claim on any device. */
  ceilingBytes?: number
}

export interface LaneBudget {
  /** Bytes the whole transfer may use for buffers. */
  totalBytes: number
  /** Commits allowed in flight at once. */
  rails: number
  /** Slab buffers one upload may hold. */
  uploadSlabs: number
  /** Concurrent preview/decode lanes. */
  cpuLanes: number
  /**
   * True when one commit's smallest peak is larger than the budget.
   *
   * Nothing lowers the cost of one commit, so the budget can only limit how many
   * run. One commit may exceed the budget; two may not.
   */
  overBudget: boolean
}

/**
 * Slab sets one commit holds beyond those it may buffer.
 *
 * The SDK's slab reader allocates a fresh set of shard buffers at every slab
 * boundary and passes the finished set to the upload task. A commit holds the set
 * being filled plus whatever the batcher buffered. See
 * `sia_storage/src/erasure_coding.rs`.
 */
const COMMIT_HEADROOM_SLABS = 1
/** The lowest a buffer depth can go while still overlapping pack with upload. */
const MIN_SLABS = 1
const MAX_CPU_LANES = 4
const UNKNOWN_MEMORY_BYTES = 4 * 1024 ** 3
/**
 * Share of the device's memory the buffers may claim.
 *
 * The rail count is why the share exists, and two rails are what the ceiling is
 * sized for: two commits hold two slab sets each, so they cost four slabs, and at
 * Sia's 120 MiB slab that is 480 MiB. Five per cent of the smallest memory a
 * desktop reports (8 GiB) is 410 MiB, which buys one rail and leaves the second
 * unreachable on the machines most likely to run a large copy. A sixteenth pays
 * for the two, and the ceiling still stops a large device from reserving more.
 */
const DEFAULT_SHARE = 1 / 16
/**
 * The least a budget can be, before the slab geometry raises it: one commit.
 *
 * The SDK allocates a slab set when an upload opens, so a commit needs the set
 * being filled plus the one uploading. A smaller budget leaves a commit unable to
 * run, so the floor is one commit.
 */
const ABSOLUTE_FLOOR_BYTES = 128 * 1024 ** 2
/**
 * The most the buffers may claim: two commits at the deepest buffering.
 *
 * Two commits of three slab sets each is 720 MiB, and the ceiling sits above it so
 * the deepest choice is reachable; the depth stops growing here rather than with the
 * device, because a web page's own limit is smaller than the device's memory and
 * does not grow with it.
 */
const DEFAULT_CEILING_BYTES = 904 * 1024 ** 2
const DEFAULT_MAX_SLABS = 5
/**
 * The most commits that fit under the ceiling: three of two slab sets.
 *
 * Four would need 960 MiB, more than the ceiling allows, so the bytes decide the
 * count. Every commit a bin spends after its bytes
 * are up is per-file metadata and pin round trips, run one file at a time, and a
 * third rail overlaps a third of them with the other bins' transfers. At the ceiling
 * the same 720 MiB buys three commits with one slab of depth or two with two, and
 * the depth is the same pipe width either way.
 */
const DEFAULT_MAX_RAILS = 3

function wholeAtLeast(value: number, least: number): number {
  if (!Number.isFinite(value)) return least
  return Math.max(least, Math.floor(value))
}

/** Reads what the host reports. A field the host omits stays unknown. */
export function readDeviceSignals(
  scope: {
    navigator?: {
      hardwareConcurrency?: number
      deviceMemory?: number
      connection?: { saveData?: boolean }
    }
    document?: { visibilityState?: string }
  } = globalThis as never
): DeviceSignals {
  const nav = scope.navigator
  const cores = wholeAtLeast(Number(nav?.hardwareConcurrency ?? 1), 1)
  const gib = Number(nav?.deviceMemory)
  // deviceMemory is in GiB, rounded to a power of two. Zero means it declined.
  const memoryBytes =
    Number.isFinite(gib) && gib > 0 ? gib * 1024 ** 3 : undefined
  return {
    cores,
    ...(memoryBytes === undefined ? {} : { memoryBytes }),
    saveData: nav?.connection?.saveData === true,
    visible: scope.document?.visibilityState !== 'hidden'
  }
}

/** Total spendable buffer bytes for this device. */
export function bufferBudget(
  signals: DeviceSignals,
  geometry: LaneGeometry = { slabBytes: 1 }
): number {
  const spendable = signals.memoryBytes ?? UNKNOWN_MEMORY_BYTES
  const share = spendable * (geometry.memoryShare ?? DEFAULT_SHARE)
  // A commit is the floor: the set being filled plus the one uploading, plus
  // any extra depth the caller's geometry declares.
  const commitBytes =
    (MIN_SLABS + COMMIT_HEADROOM_SLABS) *
    wholeAtLeast(geometry.slabBytes ?? 1, 1)
  const floor =
    geometry.floorBytes ?? Math.max(ABSOLUTE_FLOOR_BYTES, commitBytes)
  // The owner's ceiling wins over the floor: a ceiling below one commit is a
  // configuration conflict, and `overBudget` is how it reads. Raising the cap here
  // would reserve more than the owner allowed and report nothing.
  const ceiling = geometry.ceilingBytes ?? DEFAULT_CEILING_BYTES
  return Math.min(ceiling, Math.max(floor, share))
}

/**
 * Rails this device can run, and how deep each may buffer.
 *
 * Rails are chosen first: as many commits as the budget allows each to hold one
 * slab plus the headroom. The remaining bytes become buffer depth. The order
 * decides the result, because the same bytes either run two commits with a shallow
 * buffer each or one commit with a deep buffer. Many small files wait on per-commit
 * work (packing, sealing, pinning), so a run of them gains more from commits in
 * flight than from depth.
 */
export function laneBudget(
  signals: DeviceSignals,
  geometry: LaneGeometry
): LaneBudget {
  const slabBytes = wholeAtLeast(geometry.slabBytes, 1)
  const maxSlabs = wholeAtLeast(
    geometry.maxSlabs ?? DEFAULT_MAX_SLABS,
    MIN_SLABS
  )
  const maxRails = wholeAtLeast(geometry.maxRails ?? DEFAULT_MAX_RAILS, 1)
  const totalBytes = bufferBudget(signals, geometry)

  const perCommitSlabs = MIN_SLABS + COMMIT_HEADROOM_SLABS
  const rails = Math.min(
    maxRails,
    wholeAtLeast(totalBytes / (perCommitSlabs * slabBytes), 1)
  )
  const uploadSlabs = Math.min(
    maxSlabs,
    Math.max(
      MIN_SLABS,
      wholeAtLeast(totalBytes / (rails * slabBytes), 0) - COMMIT_HEADROOM_SLABS
    )
  )

  const throttled = signals.saveData || !signals.visible
  const cpuLanes = throttled
    ? 1
    : Math.max(1, Math.min(signals.cores - 1, MAX_CPU_LANES))

  return {
    totalBytes,
    rails,
    uploadSlabs,
    cpuLanes,
    overBudget:
      rails * (uploadSlabs + COMMIT_HEADROOM_SLABS) * slabBytes > totalBytes
  }
}
