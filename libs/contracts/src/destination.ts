import type { Meter, Span } from './performance'
import type { EndpointBinding } from './endpoints'
import type { DestinationReceipt } from './plan'
import type { SendingProgress, WriteTimings } from './progress'
import type { EndpointSession } from './provider'
import type { FileMetadata } from './resource'

/** Opaque, read-only observations; an empty set leaves a retry unsafe. */
export interface ObservedDestinationFile {
  path: string
  id: string
  size: number
  contentHash?: `sha256:${string}`
  updatedAt?: number
  /** Destination-selected visible member of a version group. */
  isCurrent?: boolean
}

export interface WriteResult {
  success: boolean
  receipt?: DestinationReceipt
  objectId?: string
  error?: string
  path: string
  /** Absent when the write may or may not have landed. Neither answer is safe to assume. */
  effect?: 'not-committed' | 'unknown'
  retryable?: boolean
  acknowledgedObjectIds?: string[]
  timings?: WriteTimings
}

/**
 * Live observation of a write in progress.
 *
 * A destination reports the parts it is sending now. A caller may ignore this,
 * and a caller that shows it must not read it as proof that the object landed.
 */
export interface WriteOptions {
  /** Called as parts of the block land. May be called many times and is not awaited. */
  onSending?(progress: SendingProgress): void
  /**
   * Identifies the reports that belong to this call.
   *
   * A destination that reports from another thread has no call to attach a report
   * to, so the transport names the call and the report echoes the name back. Two
   * writes in flight then show their own parts rather than each other's.
   */
  progress?: string
}

/** One plain copy inside a grouped destination write. */
export interface GroupedWrite {
  /** The reviewed item this copy belongs to; echoed back in the outcome. */
  id: string
  /** The reviewed destination path, echoed into each result. */
  path: string
  /** Reviewed size. A shorter or longer read fails the write. */
  size: number
  metadata: FileMetadata
  /** Called when the destination reaches this item, so sources stay sequential. */
  open(): Promise<ReadableStream<Uint8Array>>
  /**
   * The read this copy came from, so the destination's spans join the reader's.
   *
   * A trace names one file, and the destination measures its side of the same
   * file, so a report can follow one file from the request that fetched it to the
   * slab that packed it. Absent when nothing is measuring.
   */
  trace?: string
}

export interface GroupedWriteOutcome {
  id: string
  result: WriteResult
}

export interface FileWriter extends EndpointSession {
  /** What this account may pin and has pinned, read from its own session. */
  account?(): Promise<DestinationAccount>
  inspectExisting?(
    paths: readonly string[]
  ): Promise<readonly ObservedDestinationFile[]>
  /**
   * Optional atomic replacement. The current ID must match `inspectExisting`, and
   * the token must identify the authoritative current version; a mismatch rejects
   * without writing. Success means the reviewed version was replaced, and that no
   * separate version was added.
   */
  replacement?: {
    observeCurrent(path: string): Promise<{ id: string; token: string } | null>
    replaceIfCurrent(
      path: string,
      expectedToken: string,
      data: ReadableStream<Uint8Array>,
      metadata: FileMetadata
    ): Promise<WriteResult>
  }
  /**
   * Non-atomic overwrite that a person reviewed explicitly: upload, durably
   * record the new object, then remove the reviewed current object.
   *
   * Do not delete after an uncertain upload. An extra version is stored data the
   * person can still reach.
   */
  overwrite?: {
    observeCurrent(path: string): Promise<{ id: string } | null>
    uploadThenRemoveCurrent(
      path: string,
      reviewedId: string,
      data: ReadableStream<Uint8Array>,
      metadata: FileMetadata,
      recordUploaded: (
        result: WriteResult & { success: true; objectId: string }
      ) => Promise<void>
    ): Promise<WriteResult>
    /**
     * The first half of a replacement, split off so the upload can share a block.
     *
     * Checks that the reviewed object is still current and returns the metadata
     * the new copy needs. It writes nothing, so a refusal here costs a re-read of
     * the screen and no block is opened.
     */
    stageReplacement?(
      path: string,
      reviewedId: string,
      metadata: FileMetadata
    ): Promise<{ metadata: FileMetadata } | { refused: string }>
    /**
     * The second half: check the reviewed object again, then remove it.
     *
     * Called only after the destination confirms the new copy. If it fails, both
     * the new copy and the old object remain.
     */
    removeReplaced?(
      path: string,
      reviewedId: string,
      objectId: string
    ): Promise<{ ok: true } | { error: string }>
  }
  /**
   * Adds a separate version at the same path. Success leaves the visible version
   * unchanged, and existing versions are preserved.
   */
  versions?: {
    addVersion(
      path: string,
      data: ReadableStream<Uint8Array>,
      metadata: FileMetadata
    ): Promise<WriteResult>
  }
  writeFile(
    path: string,
    data: ReadableStream<Uint8Array>,
    metadata: FileMetadata,
    options?: WriteOptions
  ): Promise<WriteResult>
  /**
   * Commits several plain copies in one destination write.
   *
   * Optional, because a destination only gains when it packs several objects into
   * one slab, and only plain copies belong in a group. A reviewed replacement or
   * version choice changes the observed state of one path, so it keeps its own
   * call. Each stream opens lazily, so sources are read one at a time, and every
   * item gets a result in request order.
   *
   * `| undefined` is explicit: a writer whose capability follows its session
   * exposes this as a getter, and an absent getter reads as `undefined`.
   */
  writeGroup?:
    | ((
        writes: readonly GroupedWrite[],
        options?: WriteOptions
      ) => Promise<readonly GroupedWriteOutcome[]>)
    | undefined
}

/**
 * One derivative inside a grouped preview write.
 *
 * Each preview is its own object, and each one would pin a whole slab alone.
 * Grouping them is a capability a destination declares, so a destination without
 * it still writes previews one at a time.
 */
export interface GroupedThumbnailWrite {
  /** Preview identity: one original, one size. */
  id: string
  /** Destination path of the derivative. */
  path: string
  /** Reviewed byte length of the derivative. */
  size: number
  metadata: FileMetadata
  /** The committed original this derivative describes. */
  original: { metadataId: string; contentHash: `sha256:${string}` }
  thumbSize: 64 | 512
  /**
   * Opened when the packer reaches this derivative. One file is open at a time,
   * however many previews the import carries, which is what bounds the budget.
   */
  open(): Promise<ReadableStream<Uint8Array>>
}

export interface GroupedThumbnailOutcome {
  id: string
  result: WriteResult
}

/** Sia's registration for this app, as the destination reports it. */
export interface AppMetadata {
  id: Uint8Array
  name: string
  description: string
  serviceUrl: string
  callbackUrl?: string
  logoUrl?: string
}

export type PackedMetadataDraft = FileMetadata & { id: string } & (
    | { kind?: 'file' }
    | { kind: 'thumb'; thumbForId: string; thumbSize: 64 | 512 }
  )

/**
 * What the destination answered, and what it measured about itself.
 *
 * A destination behind a worker measures its own commit there, and a meter carries
 * functions, so the spans come back as plain data on the result. A grouped write
 * returns the same spans on each result, because one commit served them all.
 */
export type PackedWriteResult =
  | {
      success: true
      objectId: string
      contentHash?: `sha256:${string}`
      timings?: WriteTimings
    }
  | {
      success: false
      error: string
      retryable: boolean
      acknowledgedObjectIds: string[]
      /** Only with wire evidence that nothing was sent. */
      effect?: 'not-committed'
      timings?: WriteTimings
    }

/** One object in a packed group. Placement belongs to the destination, so it needs no path. */
export interface GroupedPackedWrite {
  data: ReadableStream<Uint8Array>
  metadata: PackedMetadataDraft
  /** The read this copy came from, so its spans join the reader's. */
  trace?: string
}

/**
 * What an account may pin, and what it has pinned.
 *
 * A destination charges for pinned blocks, not for files, so these are the figures
 * a screen shows and an import is measured against. They are the account's own
 * numbers, read from the session that is already open.
 */
export interface DestinationAccount {
  /** Bytes the account may pin in total. */
  limitBytes: number
  /** Bytes pinned today, padding included. */
  pinnedBytes: number
  /** Bytes the account can still pin. Never negative. */
  freeBytes: number
  /** When the account last changed, in epoch milliseconds, when it is reported. */
  lastUsedAt?: number
}

/**
 * An account as the SDK reports it.
 *
 * The counts are bigints because a pinned byte count can outgrow a JavaScript
 * number, and a build that answers in numbers is still answering in bytes; this is
 * the raw record, before it is stated as a screen's figures.
 */
export interface AccountUsage {
  /** Bytes the account may pin in total. */
  maxPinnedData: bigint | number
  /** Bytes pinned today, padding included. */
  pinnedData: bigint | number
  /** Bytes the indexer says are still free. */
  remainingStorage: bigint | number
  /** When the account last changed, when the indexer reports it. */
  lastUsed?: Date | null
}

/**
 * A destination that packs several objects into one slab.
 *
 * This is separate from `FileWriter` because packing changes what a write costs,
 * not where it places anything, so an owning endpoint takes either role.
 */
export interface SiaPackedWriter {
  describe?(): Promise<EndpointBinding>
  /** What this account may pin and has pinned, read from its own session. */
  account?(): Promise<DestinationAccount>
  inspectExisting?(
    paths: readonly string[]
  ): Promise<readonly ObservedDestinationFile[]>
  deleteObject?(id: string): Promise<void>
  writePacked(
    data: ReadableStream<Uint8Array>,
    metadata: PackedMetadataDraft,
    options: {
      dataShards: number
      parityShards: number
      /** Slab buffers to hold, decided from the memory budget. */
      maxBufferedSlabs?: number
      /** Live observation of the block being sent; the receipt stays separate. */
      onSending?(progress: SendingProgress): void
      /** Names this upload, so its reports are told apart from another's. */
      progress?: string
      /** Where this commit's timing goes, when a run is being measured. */
      meter?: Meter
      /** The run this commit belongs to, as an opaque id. */
      trace?: string
      /**
       * Spans this write measured where it ran, handed over once per call.
       *
       * A worker cannot hand a meter back, so its spans travel as plain data and
       * arrive here whether the write returned or failed.
       */
      onSpans?(spans: readonly Span[]): void
    }
  ): Promise<PackedWriteResult>
  /** One packed upload for several objects. Sources are read in request order. */
  writeGroup?(
    writes: readonly GroupedPackedWrite[],
    options: {
      dataShards: number
      parityShards: number
      maxBufferedSlabs?: number
      /** Live observation of the block being sent; the receipts stay separate. */
      onSending?(progress: SendingProgress): void
      /** Names this upload, so its reports are told apart from another's. */
      progress?: string
      /** Where this commit's timing goes, when a run is being measured. */
      meter?: Meter
      /** The run this commit belongs to, as an opaque id. */
      trace?: string
      /** One commit served the group, so its spans arrive once for the call. */
      onSpans?(spans: readonly Span[]): void
    }
  ): Promise<readonly PackedWriteResult[]>
}
