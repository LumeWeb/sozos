/**
 * Sia slab geometry, as physical constants.
 *
 * A slab is `SECTOR_SIZE` per shard across `DATA_SHARDS + PARITY_SHARDS` shards.
 * The SDK's `SlabReader` allocates all of those zeroed shard buffers when an
 * upload starts (`erasure_coding.rs`, `vec![vec![0u8; SECTOR_SIZE]; total_shards]`).
 * An in-flight packed upload therefore holds `SIA_SLAB_BYTES` even for a 19 KB file,
 * and a partial slab is padded: `finish()` returns every
 * shard, and the trailing space stays in the slab as dead padding.
 *
 * `SIA_OPTIMAL_DATA_BYTES` is what the SDK calls `optimalDataSize()`: the payload
 * a slab is designed to carry. It is also the value to pack against.
 */
export const SECTOR_BYTES = 4 * 1024 * 1024
export const DATA_SHARDS = 10
export const PARITY_SHARDS = 20
export const TOTAL_SHARDS = DATA_SHARDS + PARITY_SHARDS

/** Payload one slab carries: 40 MiB. Matches `Sdk.optimalDataSize()`. */
export const SIA_OPTIMAL_DATA_BYTES = SECTOR_BYTES * DATA_SHARDS
/** Buffered bytes one slab occupies while it is being filled: 120 MiB. */
export const SIA_SLAB_BYTES = SECTOR_BYTES * TOTAL_SHARDS

/**
 * What one upload is expected to hold, for budget arithmetic only.
 *
 * The requested buffering plus the one set being filled. The SDK replaces the shard
 * buffers at every slab boundary: the finished set goes to the upload task while a
 * fresh, zeroed set starts filling. A caller therefore holds the depth it asks for
 * plus one more set.
 */
export function uploadPeakBytes(maxBufferedSlabs: number): number {
  return (Math.max(1, Math.floor(maxBufferedSlabs)) + 1) * SIA_SLAB_BYTES
}

/**
 * What one commit holds at its shallowest: the slab being filled plus the one
 * uploading. A device that cannot provide this cannot copy at all, so it is the
 * floor for a budget and the size a probe asks for.
 */
export const ONE_COMMIT_BYTES = uploadPeakBytes(1)
