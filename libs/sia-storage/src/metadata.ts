import type { PackedMetadataDraft } from '@sozos/contracts'

export type CompletedSiaStorageMetadata = PackedMetadataDraft & {
  hash: `sha256:${string}`
}

/**
 * The destination checks required fields before upload and fills the
 * byte-derived hash only after consuming the reviewed stream.
 */
export function assertSiaMetadataDraft(metadata: PackedMetadataDraft): void {
  if (
    !metadata.id?.trim() ||
    !metadata.name?.trim() ||
    !metadata.type?.trim() ||
    !Number.isSafeInteger(metadata.size) ||
    metadata.size <= 0 ||
    !Number.isFinite(metadata.createdAt) ||
    metadata.createdAt <= 0 ||
    !Number.isFinite(metadata.updatedAt) ||
    metadata.updatedAt <= 0
  )
    throw new Error('Incomplete Sia Storage metadata')
  if (
    metadata.kind === 'thumb' &&
    (!metadata.thumbForId?.trim() || ![64, 512].includes(metadata.thumbSize))
  )
    throw new Error('Invalid Sia Storage thumbnail relationship')
}

/** Encodes only metadata admitted by the destination's pre-dispatch check. */
export function encodeFileMetadata(
  metadata: CompletedSiaStorageMetadata
): ArrayBuffer {
  assertSiaMetadataDraft(metadata)
  const common = {
    version: 1,
    id: metadata.id,
    name: metadata.name,
    type: metadata.type,
    size: metadata.size,
    hash: metadata.hash,
    createdAt: metadata.createdAt,
    updatedAt: metadata.updatedAt
  }
  const value =
    metadata.kind === 'thumb'
      ? {
          ...common,
          kind: 'thumb',
          thumbForId: metadata.thumbForId,
          thumbSize: metadata.thumbSize
        }
      : {
          ...common,
          kind: 'file',
          directory: metadata.directory || '',
          tags: [],
          trashedAt: null
        }
  return new TextEncoder().encode(JSON.stringify(value)).buffer as ArrayBuffer
}
