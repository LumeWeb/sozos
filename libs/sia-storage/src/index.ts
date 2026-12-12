import { getLogger } from '@logtape/logtape'
import {
  isAdmissionRejected,
  isRailLimitUnreadable,
  messageOf,
  railLimitUnreadable,
  type FileMetadata,
  type FileWriter,
  type WriteResult,
  type AppMetadata,
  type DestinationAccount,
  type SiaPackedWriter,
  type GroupedWrite,
  type GroupedWriteOutcome,
  type GroupedThumbnailWrite,
  type GroupedThumbnailOutcome,
  type PackedMetadataDraft,
  type PackedWriteResult,
  type WriteOptions
} from '@sozos/contracts'
import { DEFAULT_INDEXER_URL, type Meter, type Span } from '@sozos/contracts'
import { assertSiaMetadataDraft } from './metadata'
import {
  createWritePool,
  DATA_SHARDS,
  PARITY_SHARDS,
  readDeviceSignals,
  SLAB_BYTES,
  writeBudget
} from '@lumeweb/sia-upload-pool'
export { createPackedWriter } from './writer'
export { destinationAccountOf } from './account'
export {
  createSiaInventoryScanner,
  scanSiaInventory,
  siaDisplayedPath
} from './inventory'
export type { SiaEventSummary, SiaInventoryCursor } from './inventory'
export {
  commitPeakBytes,
  DATA_SHARDS,
  OPTIMAL_DATA_BYTES,
  PARITY_SHARDS,
  SECTOR_BYTES,
  SLAB_BYTES
} from '@lumeweb/sia-upload-pool'

// Sia Storage app identity
const APP_ID = new Uint8Array([
  172, 56, 217, 28, 251, 37, 13, 80, 130, 10, 12, 101, 134, 40, 102, 43, 140,
  45, 207, 198, 165, 243, 254, 77, 87, 85, 235, 10, 123, 103, 238, 172
])

const APP_META: AppMetadata = {
  id: APP_ID,
  name: 'Sia Storage',
  description: 'Privacy-first, decentralized cloud storage',
  serviceUrl: DEFAULT_INDEXER_URL
}

export { encodeFileMetadata } from './metadata'

/**
 * Opens a reviewed source only when the destination reaches it.
 *
 * A group holds one stream per item across the worker boundary, and the packer adds
 * them in order, so wrapping each source keeps one provider stream open at a time.
 * A source the group does not reach is not opened.
 */
function lazySource(open: () => Promise<ReadableStream<Uint8Array>>) {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  // Cancellation can arrive while the source is still opening, and a stream that
  // nobody wanted must not be read.
  let cancelled: { reason: unknown } | undefined
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          if (!reader) {
            const opened = await open()
            if (cancelled) {
              await opened.cancel(cancelled.reason).catch(() => {})
              return
            }
            reader = opened.getReader()
          }
          const chunk = await reader.read()
          if (chunk.done) {
            reader.releaseLock()
            reader = undefined
            controller.close()
          } else controller.enqueue(chunk.value)
        } catch (error) {
          controller.error(error)
        }
      },
      async cancel(reason) {
        const pending = reader
        reader = undefined
        if (!pending) {
          cancelled = { reason }
          return
        }
        try {
          await pending.cancel(reason)
        } catch {
          /* Cancellation never replaces the reported outcome. */
        }
        pending.releaseLock()
      }
    },
    { highWaterMark: 0 }
  )
}

/**
 * A derivative's metadata, or the reason it cannot be written.
 *
 * Shared by the single and grouped paths so a preview's identity means the same
 * thing however it was sent: one original, one size, one new metadata id.
 */
function thumbnailDraft(
  metadata: FileMetadata,
  original: { metadataId: string; contentHash: `sha256:${string}` },
  size: 64 | 512,
  bytes: number,
  path: string
): PackedMetadataDraft | string {
  if (
    !original.metadataId?.trim() ||
    !/^sha256:[a-f0-9]{64}$/.test(original.contentHash)
  )
    return 'Missing committed original identity'
  const draft = {
    ...metadata,
    // The destination checks the stream against this length, so it is the length the
    // caller reviewed rather than the one the metadata came with.
    size: bytes as FileMetadata['size'],
    id: crypto.randomUUID(),
    kind: 'thumb' as const,
    thumbForId: original.metadataId,
    thumbSize: size
  }
  try {
    assertSiaMetadataDraft(draft)
    return draft as PackedMetadataDraft
  } catch (error) {
    return `${messageOf(error)} (${path})`
  }
}

const log = getLogger(['sozos', 'sia', 'storage'])

export class SiaStorageWriter implements FileWriter {
  /**
   * What this account may pin, and what it has pinned.
   *
   * Read on demand and not cached: free space moves when anything else on the
   * account writes or deletes, and the review decides whether an import fits from
   * the number it is given now.
   */
  async account(): Promise<DestinationAccount> {
    const sdk = this.sdk
    if (!sdk?.account)
      throw new Error(
        'Sozos couldn’t read your Sia storage. Reconnect before importing.'
      )
    return sdk.account()
  }

  /**
   * Slab buffers this writer may ask the SDK to hold.
   *
   * Derived from the device by default: one packed upload already holds
   * `SLAB_BYTES` (120 MiB) of zeroed shard buffers before it reads a byte, so
   * this value is the budget's `slabDepth`. Tests inject a fixed value.
   */
  private readonly uploadSlabs: () => number
  /**
   * Commits this writer allows in flight at once.
   *
   * Derived from the device by default, from the same budget the slab count
   * comes from: each commit holds about two slabs at its peak, so a device
   * that can afford one is told one. Tests inject a fixed value.
   */
  private readonly rails: () => number
  /**
   * Where each commit's timing goes, when a tab is measuring itself.
   *
   * A getter rather than a meter, because a measurement can be turned on after
   * the writer exists and a value read once would pin it to the wrong answer. A
   * meter carries functions, so it cannot be posted to a worker and has to be
   * handed to a writer in the realm that records it.
   */
  private readonly meter: (() => Meter | undefined) | undefined
  /**
   * Spans a write measured behind the worker, recorded once for the call.
   *
   * The writer hands them over through the sink of the call itself, because a
   * meter carries functions and a worker has none of this side's.
   */
  private readonly recording = (spans: readonly Span[]): void => {
    this.meter?.()?.record(spans, 'worker')
  }
  constructor(
    options: {
      uploadSlabs?: () => number
      rails?: () => number
      meter?: () => Meter | undefined
    } = {}
  ) {
    const budget = () =>
      writeBudget(readDeviceSignals(), { slabBytes: SLAB_BYTES })
    this.uploadSlabs = options.uploadSlabs ?? (() => budget().slabDepth)
    this.rails = options.rails ?? (() => budget().commits)
    this.meter = options.meter ?? undefined
  }
  // Commits: the device decides how many fit, and a caller that starts more waits
  // for a permit.
  private readonly rail = createWritePool(() => this.readableRailLimit())
  /**
   * The commit limit, or the refusal that names why it cannot be read.
   *
   * The pool reads the limit on every acquisition, so an unusable reading must
   * refuse the call that read it rather than park the first commit on a comparison
   * that can never pass. The refusal is this process's, before any work began, so
   * it carries the name a rejection classifier reports as not committed.
   */
  private readableRailLimit(): number {
    const raw = this.rails()
    if (!Number.isFinite(raw))
      throw railLimitUnreadable(
        `A rail limit must be a finite number, got ${String(raw)}`
      )
    return raw
  }
  // In-memory only: reuse requires the same object, path and reviewed fields, and
  // the identity does not survive a reload or a rebuilt object.
  private readonly logicalIds = new WeakMap<
    FileMetadata,
    { path: string; snapshot: FileMetadata; id: string }
  >()
  private sdk: SiaPackedWriter | null = null
  // Optional, and absent when unset: a writer that cannot observe and delete has
  // no overwrite. A writer that has been switched off is a different thing.
  overwrite?: NonNullable<FileWriter['overwrite']>

  // A version is a new pinned object with a new metadata identity, even if a
  // caller reuses its metadata object. This does not select the visible version.
  readonly versions = {
    addVersion: (
      path: string,
      data: ReadableStream<Uint8Array>,
      metadata: FileMetadata
    ) => this.writeFile(path, data, { ...metadata })
  }

  async initialize(sdk: SiaPackedWriter): Promise<void> {
    this.sdk = sdk
    delete this.overwrite
    if (sdk.deleteObject && sdk.inspectExisting) {
      const assertSession = () => {
        if (this.sdk !== sdk)
          throw new Error(
            'Your Sia connection changed. Check both copies in your Sia app before trying again.'
          )
      }
      const observeCurrent = async (path: string) => {
        assertSession()
        const versions = await this.inspectExisting([path])
        assertSession()
        if (
          versions.some(
            (entry) =>
              entry.path !== path ||
              !entry.id ||
              !Number.isSafeInteger(entry.updatedAt) ||
              typeof entry.isCurrent !== 'boolean'
          ) ||
          versions.filter((entry) => entry.isCurrent).length !==
            (versions.length ? 1 : 0)
        )
          throw new Error('Sia current-file observation is incomplete')
        const current = versions.find((entry) => entry.isCurrent)
        return current ? { id: current.id } : null
      }
      /* Verify the reviewed object is still current, and stamp the new copy later
         than every version. No writes: a refusal costs a re-read and no block. */
      const stageReplacement = async (
        path: string,
        reviewedId: string,
        metadata: FileMetadata
      ): Promise<
        { metadata: FileMetadata } | { refused: string; retryable: boolean }
      > => {
        try {
          const current = await observeCurrent(path)
          if (!current || current.id !== reviewedId)
            return {
              refused: 'The current Sia file changed. Review it again.',
              retryable: false
            }
          const versions = await this.inspectExisting([path])
          if (
            versions.some(
              (item) =>
                item.path !== path ||
                !item.id ||
                !Number.isSafeInteger(item.updatedAt)
            ) ||
            versions.filter((item) => item.isCurrent).length !== 1 ||
            !versions.some((item) => item.id === reviewedId && item.isCurrent)
          )
            return {
              refused: 'The current Sia file changed. Review it again.',
              retryable: false
            }
          const latest = Math.max(
            Date.now(),
            metadata.updatedAt,
            ...versions.map((item) => item.updatedAt! + 1)
          )
          if (!Number.isSafeInteger(latest))
            return {
              refused: 'Sia file modification time is invalid',
              retryable: false
            }
          return { metadata: { ...metadata, updatedAt: latest } }
        } catch (error) {
          // Nothing above writes, and a refused observation never ran at all.
          if (isAdmissionRejected(error) || isRailLimitUnreadable(error))
            // Both refusals happened before anything was written, so the file is
            // unchanged and the same copy can be retried as it stands.
            return {
              refused: isAdmissionRejected(error)
                ? 'Sia was busy with another operation, so this file was not replaced.'
                : 'The device did not report how many writes it can run at once, so this file was not replaced.',
              retryable: true
            }
          throw error
        }
      }
      /* Re-verify, then delete the reviewed object. Only for a confirmed copy. */
      const removeReplaced = async (
        path: string,
        reviewedId: string,
        objectId: string
      ): Promise<{ ok: true } | { error: string }> => {
        try {
          const observed = await this.inspectExisting([path])
          if (
            !observed.some(
              (entry) => entry.path === path && entry.id === reviewedId
            )
          )
            throw new Error(
              'The Sia file you reviewed is no longer visible. Check both copies in your Sia app before trying again.'
            )
          const visible = observed.filter((entry) => entry.isCurrent)
          if (
            visible.length !== 1 ||
            (visible[0]!.id !== reviewedId && visible[0]!.id !== objectId)
          )
            throw new Error(
              'A different Sia file is now current. Check both copies in your Sia app before trying again.'
            )
          assertSession()
          // The reviewed object belongs to the connection that saw it: a reconnect
          // while this waits for a rail must not send the deletion to a new session.
          const session = this.sdk
          await this.rail(() => session!.deleteObject!(reviewedId))
          return { ok: true }
        } catch (error) {
          return {
            error: messageOf(error)
          }
        }
      }
      this.overwrite = {
        observeCurrent,
        uploadThenRemoveCurrent: async (
          path,
          reviewedId,
          data,
          metadata,
          recordUploaded
        ) => {
          const staged = await stageReplacement(path, reviewedId, metadata)
          if ('refused' in staged)
            return {
              success: false,
              effect: 'not-committed',
              path,
              retryable: staged.retryable,
              error: staged.refused
            }
          const uploaded = await this.writeFile(path, data, staged.metadata)
          if (!uploaded.success) return uploaded
          if (!uploaded.objectId)
            return {
              success: false,
              effect: 'unknown',
              path,
              retryable: false,
              error:
                'Sia reported a completed upload but did not return an object ID. Check both copies in your Sia app before trying again.'
            }
          // If recording the confirmed upload fails, never begin deletion.
          await recordUploaded({
            ...uploaded,
            success: true,
            objectId: uploaded.objectId
          })
          const removed = await removeReplaced(
            path,
            reviewedId,
            uploaded.objectId
          )
          if ('error' in removed)
            return {
              success: false,
              effect: 'unknown',
              path,
              objectId: uploaded.objectId,
              retryable: false,
              error: removed.error
            }
          return uploaded
        },
        // The two halves above, exposed so a grouped commit can carry the upload:
        // the delete still happens only after the destination confirmed the copy.
        stageReplacement,
        removeReplaced
      }
    }
  }

  async describe() {
    const sdk = this.sdk
    if (!sdk?.describe) {
      // The sentence a person sees asks them to reconnect; the report needs the
      // reason to know whether reconnecting can help.
      log.warning(
        'the destination could not be described: {capability} unavailable',
        {
          capability: 'describe'
        }
      )
      throw new Error(
        'Your Sia connection couldn’t be verified. Reconnect before importing.'
      )
    }
    return this.rail(() => sdk.describe!())
  }

  getAppMeta(): AppMetadata {
    return APP_META
  }

  async inspectExisting(paths: readonly string[]) {
    const sdk = this.sdk
    if (!sdk?.inspectExisting) {
      log.warning(
        'the destination could not check existing files: {capability} unavailable for {paths} paths',
        { capability: 'inspectExisting', paths: paths.length }
      )
      throw new Error(
        'Sozos couldn’t check files already in Sia Storage. Reconnect before reviewing.'
      )
    }
    return this.rail(() => sdk.inspectExisting!(paths))
  }

  async writeFile(
    path: string,
    data: ReadableStream<Uint8Array>,
    metadata: FileMetadata,
    options?: WriteOptions
  ): Promise<WriteResult> {
    if (!this.sdk) {
      return {
        success: false,
        effect: 'not-committed',
        error: 'SDK not initialized',
        path
      }
    }

    if (!Number.isSafeInteger(metadata.size) || metadata.size <= 0) {
      return {
        success: false,
        retryable: false,
        effect: 'not-committed',
        error: 'Sia Storage does not support zero or invalid file sizes',
        path
      }
    }

    const snapshot: FileMetadata = {
      name: metadata.name,
      type: metadata.type,
      size: metadata.size,
      directory: metadata.directory,
      createdAt: metadata.createdAt,
      updatedAt: metadata.updatedAt
    }
    try {
      assertSiaMetadataDraft({ ...snapshot, id: 'preflight' })
    } catch (error) {
      return {
        success: false,
        effect: 'not-committed',
        retryable: false,
        error: messageOf(error),
        path
      }
    }
    const prepared = this.logicalIds.get(metadata)
    const unchanged =
      prepared?.path === path &&
      (Object.keys(snapshot) as (keyof FileMetadata)[]).every((field) =>
        Object.is(prepared.snapshot[field], snapshot[field])
      )
    const id = unchanged ? prepared.id : crypto.randomUUID()
    this.logicalIds.set(metadata, { path, snapshot, id })
    const draft = { ...snapshot, id }
    try {
      const sdk = this.sdk
      const maxBufferedSlabs = Math.max(1, Math.floor(this.uploadSlabs()))
      const meter = this.meter?.()
      const result = await this.rail(() =>
        sdk.writePacked(data, draft, {
          dataShards: DATA_SHARDS,
          parityShards: PARITY_SHARDS,
          maxBufferedSlabs,
          ...(options?.onSending ? { onSending: options.onSending } : {}),
          // A trace is a string and travels; a meter carries functions and stays on
          // the side that records it. No trace means nobody is measuring, so the
          // worker records nothing.
          ...(meter ? { trace: id } : {}),
          // Spans arrive once for the call, on the side that wrote them.
          ...(meter ? { onSpans: this.recording } : {})
        })
      )
      return {
        ...result,
        path,
        ...(result.success && result.contentHash
          ? { receipt: { metadataId: id, contentHash: result.contentHash } }
          : {})
      }
    } catch (error) {
      // Refusing the call is evidence it never began, so nothing was written. The
      // cause still matters: a destination that refused is not the same as a device
      // limit this process could not read.
      if (isAdmissionRejected(error) || isRailLimitUnreadable(error))
        return {
          success: false,
          effect: 'not-committed',
          retryable: true,
          error: isAdmissionRejected(error)
            ? 'Sia was busy with another operation, so nothing was written for this file.'
            : 'The device did not report how many writes it can run at once, so nothing was written for this file.',
          path
        }
      // A disconnected worker can have committed the write before losing its reply.
      return {
        success: false,
        retryable: false,
        error: messageOf(error),
        path
      }
    }
  }

  /**
   * Grouped writes exist only when the session can pack several objects at once.
   *
   * Advertising the method regardless would refuse every group and send each
   * item through a second read, so the capability follows the session.
   */
  get writeGroup(): NonNullable<FileWriter['writeGroup']> | undefined {
    return this.sdk?.writeGroup ? this.#commitGroup : undefined
  }

  /**
   * One packed upload for several plain copies.
   *
   * Sia pads a trailing slab, and the indexer charges a slab's payload capacity
   * whatever it holds, so grouping is what makes a
   * migration fit in a plan. The group is one commit: items the SDK packs
   * successfully get their own weak receipt, and anything that fails without a
   * declared contract stays uncertain for the whole group.
   */
  readonly #commitGroup = async (
    writes: readonly GroupedWrite[],
    options?: WriteOptions
  ): Promise<readonly GroupedWriteOutcome[]> => {
    const sdk = this.sdk
    const refused = (
      write: GroupedWrite,
      error: string,
      effect?: 'not-committed'
    ): GroupedWriteOutcome => ({
      id: write.id,
      result: {
        success: false,
        path: write.path,
        error,
        retryable: false,
        ...(effect ? { effect } : {})
      }
    })
    if (!sdk)
      return writes.map((write) => refused(write, 'SDK not initialized'))
    if (!sdk.writeGroup)
      return writes.map((write) =>
        refused(write, 'Grouped Sia writes are unavailable')
      )

    const decided = new Map<string, WriteResult>()
    const usable: { write: GroupedWrite; draft: PackedMetadataDraft }[] = []
    for (const write of writes) {
      const snapshot: FileMetadata = {
        name: write.metadata.name,
        type: write.metadata.type,
        size: write.metadata.size,
        directory: write.metadata.directory,
        createdAt: write.metadata.createdAt,
        updatedAt: write.metadata.updatedAt
      }
      // A derivative keeps its identity through the group: the same snapshot
      // fields as a copy, plus what makes it a preview of a specific original.
      const derivative = write.metadata as FileMetadata & {
        kind?: string
        thumbForId?: string
        thumbSize?: 64 | 512
      }
      if (
        derivative.kind === 'thumb' &&
        derivative.thumbForId &&
        derivative.thumbSize
      )
        Object.assign(snapshot, {
          kind: 'thumb',
          thumbForId: derivative.thumbForId,
          thumbSize: derivative.thumbSize
        })
      if (!Number.isSafeInteger(snapshot.size) || snapshot.size <= 0) {
        decided.set(write.id, {
          success: false,
          path: write.path,
          effect: 'not-committed',
          retryable: false,
          error: 'Sia Storage does not support zero or invalid file sizes'
        })
        continue
      }
      try {
        assertSiaMetadataDraft({ ...snapshot, id: 'preflight' })
      } catch (error) {
        decided.set(write.id, {
          success: false,
          path: write.path,
          effect: 'not-committed',
          retryable: false,
          error: messageOf(error)
        })
        continue
      }
      // An identity the caller already assigned is the one the object carries: a
      // derivative's preview is named before the group is built, and a receipt that
      // reported a different id would name a metadata record nothing holds.
      const assigned = (write.metadata as { id?: string }).id?.trim()
      const prepared = assigned
        ? undefined
        : this.logicalIds.get(write.metadata)
      const unchanged =
        prepared?.path === write.path &&
        (Object.keys(snapshot) as (keyof FileMetadata)[]).every((field) =>
          Object.is(prepared.snapshot[field], snapshot[field])
        )
      const id = assigned || (unchanged ? prepared!.id : crypto.randomUUID())
      if (!assigned)
        this.logicalIds.set(write.metadata, { path: write.path, snapshot, id })
      usable.push({ write, draft: { ...snapshot, id } })
    }

    if (usable.length) {
      const maxBufferedSlabs = Math.max(1, Math.floor(this.uploadSlabs()))
      // One commit serves the whole group, so its trace names the commit and not a
      // file, and the meter that asked for it is the one that records the answer.
      const groupTrace = this.meter?.() ? crypto.randomUUID() : undefined
      let results: readonly PackedWriteResult[]
      try {
        results = await this.rail(() =>
          sdk.writeGroup!(
            usable.map(({ write, draft }) => ({
              data: lazySource(write.open),
              metadata: draft,
              ...(write.trace === undefined ? {} : { trace: write.trace })
            })),
            {
              dataShards: DATA_SHARDS,
              parityShards: PARITY_SHARDS,
              maxBufferedSlabs,
              ...(options?.onSending ? { onSending: options.onSending } : {}),
              ...(groupTrace ? { trace: groupTrace } : {}),
              ...(groupTrace ? { onSpans: this.recording } : {})
            }
          )
        )
      } catch (error) {
        // Refused before anything was written: each item is its own truth.
        if (!isAdmissionRejected(error) && !isRailLimitUnreadable(error)) {
          // Everything else happened inside one commit, and a commit that fails
          // after its first byte cannot say which files arrived. Reporting that
          // as N independent results would hide the block from the caller, so
          // the failure is thrown as the group it is.
          throw error instanceof Error ? error : new Error(String(error))
        }
        for (const { write } of usable)
          decided.set(write.id, {
            success: false,
            effect: 'not-committed',
            retryable: true,
            path: write.path,
            error: isRailLimitUnreadable(error)
              ? 'The device did not report how many writes it can run at once, so nothing was written for these files.'
              : 'Sia was busy with another operation, so nothing was written for these files.'
          })
        results = []
      }
      for (const [index, result] of results.entries()) {
        const entry = usable[index]
        if (!entry) continue
        decided.set(entry.write.id, {
          ...result,
          path: entry.write.path,
          ...(result.success && result.contentHash
            ? {
                receipt: {
                  metadataId: entry.draft.id,
                  contentHash: result.contentHash
                }
              }
            : {})
        })
      }
    }

    return writes.map((write) => {
      const result = decided.get(write.id)
      // A missing outcome is a defect.
      if (!result)
        throw new Error(
          `Sia grouped write returned no outcome for ${write.path}`
        )
      return { id: write.id, result }
    })
  }

  /**
   * One commit for a set of derivatives.
   *
   * Each preview is a separate object, so each would pin its own slab: two
   * previews of one photo cost two blocks and five minutes of waiting for two
   * small PNGs. They are small and they belong together, so they use the same
   * packed commit as a grouped copy, with derivative metadata and no effect on the
   * original's receipt.
   */
  get writeThumbnails():
    | ((
        writes: readonly GroupedThumbnailWrite[]
      ) => Promise<readonly GroupedThumbnailOutcome[]>)
    | undefined {
    return this.sdk?.writeGroup ? this.#commitThumbnails : undefined
  }

  readonly #commitThumbnails = async (
    writes: readonly GroupedThumbnailWrite[]
  ): Promise<readonly GroupedThumbnailOutcome[]> => {
    const refused = (
      write: GroupedThumbnailWrite,
      error: string
    ): GroupedThumbnailOutcome => ({
      id: write.id,
      result: {
        success: false,
        effect: 'not-committed',
        retryable: false,
        error,
        path: write.path
      }
    })
    const usable: GroupedWrite[] = []
    const decided = new Map<string, GroupedThumbnailOutcome>()
    for (const write of writes) {
      const draft = thumbnailDraft(
        write.metadata,
        write.original,
        write.thumbSize,
        write.size,
        write.path
      )
      if (!Number.isSafeInteger(write.size) || write.size <= 0) {
        decided.set(write.id, refused(write, 'Unsupported preview size'))
        continue
      }
      if (typeof draft === 'string') {
        decided.set(write.id, refused(write, draft))
        continue
      }
      usable.push({
        id: write.id,
        path: write.path,
        size: write.size,
        metadata: draft,
        open: () => write.open()
      })
    }
    const outcomes = usable.length ? await this.#commitGroup(usable) : []
    for (const outcome of outcomes) {
      // The packed writer reports the byte hash alongside the plain result.
      const packed = outcome.result as WriteResult & {
        contentHash?: `sha256:${string}`
      }
      const draft = usable.find((write) => write.id === outcome.id)
        ?.metadata as PackedMetadataDraft | undefined
      decided.set(outcome.id, {
        id: outcome.id,
        result: {
          ...outcome.result,
          ...(packed.success && packed.contentHash && draft
            ? {
                receipt: {
                  metadataId: draft.id,
                  contentHash: packed.contentHash
                }
              }
            : {})
        }
      })
    }
    // A missing outcome is a defect.
    return writes.map(
      (write) =>
        decided.get(write.id) ??
        refused(write, 'Sia returned no outcome for this preview')
    )
  }

  /** A derivative is a separate object, so the original's receipt stays as it was. */
  async writeThumbnail(
    path: string,
    data: ReadableStream<Uint8Array>,
    metadata: FileMetadata,
    original: { metadataId: string; contentHash: `sha256:${string}` },
    size: 64 | 512
  ): Promise<WriteResult> {
    if (!this.sdk)
      return {
        success: false,
        effect: 'not-committed',
        error: 'SDK not initialized',
        path
      }
    const built = thumbnailDraft(metadata, original, size, metadata.size, path)
    if (typeof built === 'string')
      return {
        success: false,
        effect: 'not-committed',
        retryable: false,
        error: built,
        path
      }
    const draft = built
    const id = draft.id
    try {
      const sdk = this.sdk
      const maxBufferedSlabs = Math.max(1, Math.floor(this.uploadSlabs()))
      const meter = this.meter?.()
      const result = await this.rail(() =>
        sdk.writePacked(data, draft, {
          dataShards: DATA_SHARDS,
          parityShards: PARITY_SHARDS,
          maxBufferedSlabs,
          ...(meter ? { trace: id } : {}),
          // Spans arrive once for the call, on the side that wrote them.
          ...(meter ? { onSpans: this.recording } : {})
        })
      )
      return {
        ...result,
        path,
        ...(result.success && result.contentHash
          ? { receipt: { metadataId: id, contentHash: result.contentHash } }
          : {})
      }
    } catch (error) {
      if (isAdmissionRejected(error) || isRailLimitUnreadable(error))
        return {
          success: false,
          effect: 'not-committed',
          retryable: true,
          path,
          error: isAdmissionRejected(error)
            ? 'Sia was busy with another operation, so no preview was written.'
            : 'The device did not report how many writes it can run at once, so no preview was written.'
        }
      return {
        success: false,
        retryable: false,
        error: messageOf(error),
        path
      }
    }
  }
}

export const siaStorageApplication = {
  name: 'sia-storage',
  /**
   * What this destination commits, stated by the destination rather than read off
   * a live session.
   *
   * A reviewed replacement here is an upload plus a delete the session can split
   * (`stageReplacement` then `removeReplaced`), so the upload shares the block its
   * neighbours fill. The declaration is what a screen can ask before a session
   * exists: a plan restored after a reload has no writer, and a screen that asked
   * the writer would redraw every replaced file as a commit of its own.
   */
  commits: { groupedReplacements: true },
  create: (options?: { uploadSlabs?: () => number; rails?: () => number }) =>
    new SiaStorageWriter(options)
}
export type { PackedSdkPort, OwnedPackedWriter } from './writer'
