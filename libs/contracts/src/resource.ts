/** A byte count the type system keeps apart from a file index or a lane count. */
export type ByteSize = number & { __brand: 'ByteSize' }

/** Checksums a provider reports. No one algorithm is required. */
export interface ProviderChecksum {
  algorithm: string
  value: string
  encoding: 'hex' | 'base64' | 'opaque'
}

/**
 * A file whose bytes come from converting a native document.
 *
 * The provider performs the conversion, and the core reads only `from` and
 * `label`, so a new document type is a provider change. A converted file has no
 * stored bytes to measure: `size` is a planning bound until the source measures
 * the conversion, and it does not identify the source the way a stored file's size
 * does.
 */
export interface FileConversion {
  /** Provider-native document type, for logs and diagnostics. */
  from: string
  /** Short name for the type, such as `Google Doc`. */
  label: string
}

/**
 * One file as a source reports it. `path` is the reviewed path, built by traversal
 * from the selected root rather than from a provider path label.
 */
export interface FileResource {
  id: string
  name: string
  path: string
  /**
   * Bytes this source produces. Exact for a stored file. For a `converted` file it
   * is a planning bound until the source measures the conversion; the reviewed
   * plan carries the measured length, and the destination rejects a stream that
   * does not match.
   */
  size: ByteSize
  modifiedTime: number | null
  mimeType: string | null
  hash?: string
  checksums?: readonly ProviderChecksum[]
  revision?: string
  parentId: string
  /** Present when the bytes are converted on demand, and the source stores none. */
  converted?: FileConversion
}

export interface FolderResource {
  id: string
  name: string
  path: string
  parentId: string
  childCount?: number
}

export type ResourceEntry = FileResource | FolderResource

/**
 * Whether an entry is a folder: a folder has no `size`, and every file reports one.
 * Callers narrow the union here instead of casting.
 */
export function isFolder(entry: ResourceEntry): entry is FolderResource {
  return !('size' in entry)
}

/** Metadata a destination stores beside the bytes. */
export interface FileMetadata {
  name: string
  type: string
  size: ByteSize
  directory: string
  createdAt: number
  updatedAt: number
}

/** Frozen, reviewable metadata; provider observations remain on FileResource. */
export interface PlannedFileMetadata extends FileMetadata {
  typeBasis: 'signature' | 'reported' | 'extension' | 'unknown'
  timeBasis: 'source' | 'import-time'
}
