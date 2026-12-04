import { laneBudget, readDeviceSignals } from '@sozos/contracts'
import type { DeviceSignals } from '@sozos/contracts'
import { ONE_COMMIT_BYTES, SIA_SLAB_BYTES } from '@sozos/sia-storage'

/**
 * Whether this environment can hold a commit, asked before anything is claimed.
 *
 * A device with no memory signal (every Safari, every Firefox) is budgeted from a
 * guess, and a guess is not evidence that a commit fits. On an iPad the real limit
 * is a process one: WebKit gives a web page around 1.5 to 1.9 GiB regardless of the
 * device having eight. This asks the allocator directly instead.
 *
 * Reserving alone would answer nothing: a `WebAssembly.Memory` takes address
 * space and commits nothing until the pages are written, so a reservation
 * succeeds instantly and proves nothing. Writing one byte per page is what makes
 * the allocator commit them, and measured here at roughly nine milliseconds per
 * two hundred and forty mebibytes. The memory is dropped immediately; on a
 * device that cannot provide it, that is the failure to catch before starting, and again inside a block.
 */
export interface CommitProbe {
  /** Bytes this environment was asked to hold. */
  bytes: number
  /** Whether the whole span was committed and stayed readable. */
  fits: boolean
  /** How long the attempt took, for a screen that reports it. */
  ms: number
}

/** WebAssembly addresses at most four gibibytes in one linear memory. */
const WASM_MAX_BYTES = 4 * 1024 ** 3
/** One wasm page. Writing one byte per page is what commits them. */
const PAGE_BYTES = 64 * 1024

/**
 * Tries to hold `bytes` of linear memory, and lets go of it again.
 *
 * A span larger than one linear memory can address is not attempted: the
 * allocator would refuse on arithmetic, which reports a small device for a
 * large request.
 */
export function probeCommit(bytes = ONE_COMMIT_BYTES): CommitProbe {
  const started = Date.now()
  if (!Number.isFinite(bytes) || bytes <= 0 || bytes > WASM_MAX_BYTES)
    return { bytes, fits: false, ms: 0 }
  const pages = Math.ceil(bytes / PAGE_BYTES)
  try {
    const memory = new WebAssembly.Memory({
      initial: pages,
      maximum: pages
    })
    const view = new Uint8Array(memory.buffer)
    // Each page this touches is a page the allocator had to provide; a sparse
    // reservation would pass this loop without ever being backed.
    for (let offset = 0; offset < view.length; offset += PAGE_BYTES)
      view[offset] = 1
    const committed = view.length === pages * PAGE_BYTES
    return { bytes, fits: committed, ms: Date.now() - started }
  } catch {
    // An allocator that refuses throws a RangeError; a tab killed for memory
    // does not return at all, so the question is asked before the
    // import.
    return { bytes, fits: false, ms: Date.now() - started }
  }
}

/**
 * Whether a block can be held here, asked only where the budget cannot say.
 *
 * A reported memory answers for the device when it buys more than one commit,
 * and the rest is open: a device at the floor has a budget the size of a commit
 * and no evidence the commit fits, and a browser that reports no memory has no
 * answer of its own at all, whatever the guess behind it is worth. Those two ask
 * the allocator.
 */
export function commitFitsInThisEnvironment(
  signals: DeviceSignals = readDeviceSignals(),
  probe: (bytes: number) => CommitProbe = probeCommit
): boolean {
  const budget = laneBudget(signals, { slabBytes: SIA_SLAB_BYTES })
  if (signals.memoryBytes !== undefined && budget.totalBytes > ONE_COMMIT_BYTES)
    return true
  return probe(ONE_COMMIT_BYTES).fits
}

let held: boolean | undefined

/**
 * The answer above, asked at most once.
 *
 * The probe writes a page's worth of bytes into linear memory, so it is asked where
 * the answer is about to be used — at the press that starts a run, and once after
 * the first paint for the screen that states it beforehand — and remembered, because
 * a device does not change its mind about holding a block.
 */
export function environmentHoldsACommit(): boolean {
  held ??= commitFitsInThisEnvironment()
  return held
}
