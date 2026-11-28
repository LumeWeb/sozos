/**
 * What a person watched happen during a write.
 *
 * A missing number means the value was not measured. None of these fields shows
 * that bytes arrived at the destination.
 */

/**
 * The block the destination is sending now.
 *
 * A source that reads to the end has been read; the destination still sends the
 * block's parts and pins the object. `parts` counts the SDK's shard uploads after
 * deduplication, so it only increases.
 */
export interface SendingProgress {
  /** Parts of the block finished, out of `totalParts`. */
  parts: number
  totalParts: number
  /**
   * Blocks whose every part the hosts have taken, out of the commit's blocks.
   *
   * A block is one slab, and its parts arrive out of order, so a block is counted
   * when its last part lands rather than by dividing `parts`. Nothing here says the
   * destination confirmed them: a commit is confirmed by its finalize.
   */
  blocksSent?: number
  /** Payload bytes in the block being sent. */
  bytes: number
  totalBytes: number
  /** Milliseconds since this write started sending. */
  elapsedMs: number
  /**
   * The reviewed items inside this block, in path order.
   *
   * Several small files share one commit, so their parts go together and no
   * per-file send progress exists. A screen groups their rows under the one bar
   * the block has.
   */
  itemIds?: readonly string[]
}

/** Where a write's time went, as the destination measured it. */
export interface WriteTimings {
  /** Sending the bytes into the packer. */
  addMs?: number
  /** Sealing the commit. Shared by every file in a group. */
  sealMs?: number
  /** Writing metadata and pinning the object. */
  pinMs?: number
}

/**
 * Where one item's time went.
 *
 * `WriteTimings` covers the destination's part. This adds what only the source can
 * measure: how long its bytes took to read, and the item's total.
 */
export interface ItemTimings extends WriteTimings {
  /** Reading the source's bytes. */
  readMs?: number
  /** From the item starting to its outcome being recorded. */
  totalMs?: number
}

export interface TransferProgress {
  completedCount: number
  failedCount: number
  skippedCount: number
  bytesTransferred: number
  /** Source bytes consumed per live item, keyed by item id. */
  reading?: Record<string, number>
  /** The commit in flight, while it is being sent. */
  sending?: SendingProgress
  /**
   * Every block in flight when commits share the device on more than one rail,
   * oldest first.
   *
   * Absent when one commit runs, which is the common case and the only time
   * `sending` describes everything in flight.
   */
  sendingBlocks?: readonly SendingProgress[]
  /** Where each item's time went, keyed by item id. */
  timings?: Record<string, ItemTimings>
  /**
   * A commit that failed with files inside it. No one can tell which of those files
   * arrived, so a screen reports the block once.
   */
  blockFailure?: { count: number; itemIds: string[] }
  totalBytes: number
  pendingCount?: number
  unknownCount?: number
  transferRate: number
}
