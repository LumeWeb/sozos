import type { EndpointBinding } from './endpoints'
import type { ByteSize, FileResource } from './resource'

/** A provider session that can name the access scope it represents. */
export interface EndpointSession {
  /** Binding observations identify access scope, not credentials or authority. */
  describe(): Promise<EndpointBinding>
}

/**
 * A provider session's tokens, persisted per provider so a connection survives a
 * reload. The Sia app key is stored elsewhere: it is root authority.
 */
export interface AuthSession {
  accessToken: string
  refreshToken?: string
  expiresAt: number
  scopes: string[]
}

/**
 * What a provider reports it can do.
 *
 * A capability belongs here when code reads it. `supportsRangeRequests` is read
 * when a media signature is sampled from the first bytes; a field nothing reads
 * describes behaviour the app does not have.
 */
export interface ProviderCapabilities {
  supportsRangeRequests: boolean
}

/**
 * What review recorded about a file, which a reader can compare against the
 * account's current metadata.
 *
 * A reader that fetches metadata anyway, to find a download URL, can refuse a
 * document that changed between the review and the read. A reader whose URL comes
 * from somewhere else cannot make that comparison. The field is optional.
 */
export interface ReadFileExpectation {
  /** The revision review recorded. Absent when there is nothing to compare. */
  revision?: string | undefined
}

/**
 * A source: something that can describe, size and read its files.
 *
 * `describe(root)` names the access scope for a root folder. Two listings of one
 * drive under different roots are two bindings.
 */
export interface FileReader {
  describe(root: string): Promise<EndpointBinding>
  getMetadata(
    id: string,
    relativeDirectory?: string,
    selectedRoot?: string
  ): Promise<FileResource>
  readFile(
    id: string,
    range?: { start: number; end: number },
    signal?: AbortSignal,
    expected?: ReadFileExpectation
  ): Promise<ReadableStream<Uint8Array>>
  /**
   * Exact length of a source whose bytes are produced on demand. The call performs
   * the conversion when it does not exist yet.
   *
   * Required for a file that declares `converted`: review has no other way to size
   * it, and the destination rejects a stream whose length differs from the reviewed
   * size.
   */
  measureFile?(id: string, signal?: AbortSignal): Promise<ByteSize>
}
