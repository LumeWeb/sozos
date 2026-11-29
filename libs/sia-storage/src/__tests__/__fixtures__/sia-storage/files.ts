import type { ContentHash } from './contentHash'
/** Valid thumbnail sizes in pixels. */
export type ThumbSize = 64 | 512
export const ThumbSizes: ThumbSize[] = [64, 512]

export type FileKind = 'file' | 'thumb'

/** Fields that are stored in both the local database and the indexer metadata. */
export type FileMetadata = {
  id: string
  name: string
  type: string
  kind: FileKind
  size: number
  /**
   * Empty when no hash is known: metadata published without one, or a shared
   * file previewed before it is hashed.
   */
  hash: ContentHash | ''
  // `| undefined` is this copy's only change from upstream: this repository
  // compiles with `exactOptionalPropertyTypes`, and the upstream decoder assigns
  // these fields from a partial parse. The shape a reader sees is identical.
  thumbForId?: string | undefined
  thumbSize?: ThumbSize | undefined
  tags?: string[] | undefined
  directory?: string | undefined
  trashedAt: number | null
  createdAt: number
  /**
   * The version clock. It orders the versions of a name to pick the
   * current one, and decides remote-versus-local wins during sync, so it advances only when a
   * device changes something: applying a remote change carries that device's value, and
   * correcting a stored field to match what was observed carries none. A correction leaves the
   * clock behind remote, so sync-up skips pushing it; that only holds for a field every device
   * can observe for itself, so size is the one field corrected this way.
   */
  updatedAt: number
}
