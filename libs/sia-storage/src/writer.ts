/** Executes packed writes in the SDK owner's runtime and returns only serializable results. */
import type { Meter } from '@sozos/contracts'
import { Buffer } from 'buffer'
import { sha256 } from '@noble/hashes/sha256'
import { assertSiaMetadataDraft, encodeFileMetadata } from './metadata'
import {
  checkSourceSize,
  countedSource,
  createWritePool,
  OPTIMAL_DATA_BYTES,
  SECTOR_BYTES
} from '@lumeweb/sia-upload-pool'
import {
  isAdmissionRejected,
  STAGE,
  messageOf,
  type AccountUsage,
  type DestinationAccount,
  type SiaPackedWriter,
  type PackedWriteResult,
  type PackedMetadataDraft,
  type SendingProgress
} from '@sozos/contracts'
import { destinationAccountOf } from './account'

/** Objects being recorded and pinned together. See `pinPermit`. */
const PIN_PERMITS = 4

/**
 * What a refusal with nothing to say is called.
 *
 * A port that rejects with no value still refused the write, and the reason it gives
 * is what a screen shows; `undefined` is not a reason.
 */
const REFUSED_WITHOUT_A_REASON =
  'The destination refused this file without saying why'

interface WritableObject {
  id(): string
  updateMetadata(metadata: Buffer): void
  free?(): void
}

export interface UploadSdkOptions {
  dataShards: number
  parityShards: number
  maxBufferedSlabs?: number
  /** Where send progress goes; the SDK receives a wrapped version. */
  onSending?(progress: SendingProgress): void
  /** Where this commit's timing goes, when a run is being measured. */
  meter?: Meter
  /** The run this commit belongs to, as an opaque id. */
  trace?: string
}

interface ShardUpload {
  slabIndex: number
  shardIndex: number
}

/**
 * Counts the SDK's shard uploads into "parts of the block".
 *
 * A shard can be retried against another host, so the same (slab, part) arrives
 * twice; deduplication keeps the count increasing. The
 * total is derived from the payload, because the SDK pads a trailing slab: the
 * person is watching a block being sent, not bytes being written. A slab whose
 * every part has arrived is one block the hosts have all of, and shards arrive out
 * of order across the commit, so that is counted per slab rather than by dividing
 * the part count.
 */
function sendingTracker(
  options: UploadSdkOptions,
  payloadBytes: number,
  credit: (bytes: number) => void
) {
  const sink = options.onSending
  if (!sink && !options.meter) return undefined
  const started = Date.now()
  const seen = new Set<string>()
  const perSlab = options.dataShards + options.parityShards
  const slabParts = new Map<number, Set<number>>()
  const slabs = Math.max(1, Math.ceil(payloadBytes / OPTIMAL_DATA_BYTES))
  const totalParts = slabs * perSlab
  let blocksSent = 0
  return (shard: ShardUpload): void => {
    const key = `${shard.slabIndex}:${shard.shardIndex}`
    if (seen.has(key)) return
    seen.add(key)
    // One part of a slab is one sector leaving the device, and the commit is
    // credited as each arrives so a retried shard is not counted twice.
    credit(SECTOR_BYTES)
    const arrived = slabParts.get(shard.slabIndex) ?? new Set<number>()
    arrived.add(shard.shardIndex)
    slabParts.set(shard.slabIndex, arrived)
    if (arrived.size === perSlab) blocksSent += 1
    sink?.({
      parts: seen.size,
      totalParts,
      blocksSent: Math.min(blocksSent, slabs),
      bytes: payloadBytes,
      totalBytes: payloadBytes,
      elapsedMs: Date.now() - started
    })
  }
}

export interface PackedSdkPort<Object extends WritableObject> {
  /** The SDK's own account record, stated as a screen's figures by this writer. */
  account?(): Promise<AccountUsage>
  uploadPacked(
    options: UploadSdkOptions & {
      /** Attached by this writer from `onSending`, so callers only ever see parts. */
      onShardUploaded?: (shard: ShardUpload) => void
    }
  ): {
    add(data: ReadableStream<Uint8Array>): Promise<number | bigint>
    /** Finalize consumes the WASM upload handle, including when it rejects. */
    finalize(): Promise<Object[]>
    cancel?(): void
    free?(): void
  }
  updateObjectMetadata(object: Object): Promise<void>
  pinObject(object: Object): Promise<void>
}

export interface OwnedPackedWriter extends SiaPackedWriter {
  /** One packed upload for several objects; present because this writer packs. */
  writeGroup: NonNullable<SiaPackedWriter['writeGroup']>
  /** Release local handles after borrows drain; remote objects stay. */
  dispose(): void
}

/**
 * Forwards exactly the bytes a source produces while hashing and counting them.
 *
 * The library's counter owns the review size: it refuses a chunk that would cross
 * it, drops it, and counts what the source produced, so the bound and the byte
 * count are stated once and no byte the review did not account for is hashed or
 * forwarded. `checkSourceSize` states the precondition the count rests on: a size
 * a stream can be held to. A source that ends anywhere but at that size is the
 * item's own mismatch, not a failed read: its bytes are already in a commit, so
 * the stream closes and the caller compares the count after `add` returns.
 * `failure()` is what tells a failed read apart from that difference.
 */
function observeSource(data: ReadableStream<Uint8Array>, size: number) {
  checkSourceSize('reviewed source', size)
  const hash = sha256.create()
  const input = data.getReader()
  let readError: unknown
  let eof = false
  let stopped = false
  let inputReleased = false
  let counterReleased = false
  let pendingPull: Promise<void> | undefined
  let pumpPull: Promise<void> | undefined
  let settlement: Promise<void> | undefined
  let controller!: ReadableStreamDefaultController<Uint8Array>

  const releaseInput = () => {
    if (inputReleased) return
    inputReleased = true
    input.releaseLock()
  }
  const releaseCounter = () => {
    if (counterReleased) return
    counterReleased = true
    counter.releaseLock()
  }

  // The pump is the only reader of the caller's stream, so a failed read keeps its
  // own error and a cancellation reaches the provider with the reason the caller
  // gave. A pull that is still waiting when the stream is cancelled closes nothing:
  // its stream is already gone.
  let pumping = false
  const pumped = new ReadableStream<Uint8Array>(
    {
      pull(value) {
        pumping = true
        pumpPull = (async () => {
          try {
            const chunk = await input.read()
            if (!pumping) return
            pumping = false
            if (chunk.done) {
              releaseInput()
              value.close()
            } else value.enqueue(chunk.value)
          } catch (error) {
            pumping = false
            if (stopped) return
            readError = error
            value.error(error)
          }
        })()
        return pumpPull
      },
      cancel(reason) {
        pumping = false
        return input.cancel(reason).catch(() => {})
      }
    },
    { highWaterMark: 0 }
  )
  const counted = countedSource(pumped, size)
  const counter = counted.stream.getReader()

  const settle = (reason: unknown): Promise<void> => {
    if (eof) return Promise.resolve()
    // Only called after setup/add has settled, or when native explicitly
    // cancels its stream. Cancel unblocks a pending read before releasing.
    settlement ??= (async () => {
      stopped = true
      pumping = false
      controller.error(reason)
      await counter.cancel(reason).catch(() => {})
      // A pull that failed has already failed its stream, so this waits for the
      // read it held rather than for its answer.
      await pendingPull?.catch(() => {})
      await pumpPull?.catch(() => {})
      releaseCounter()
      releaseInput()
    })()
    return settlement
  }

  const stream = new ReadableStream<Uint8Array>(
    {
      start(value) {
        controller = value
      },
      pull(value) {
        pendingPull = (async () => {
          let chunk: ReadableStreamReadResult<Uint8Array>
          try {
            chunk = await counter.read()
          } catch {
            if (stopped) return
            // A failed read is the source's own error. What the counter refuses is
            // a size: a chunk past the review is an overrun, and a stream that
            // ended short closes here so the caller's count comparison answers for
            // it after `add` returns.
            if (readError) value.error(readError)
            else if (counted.produced() > size)
              value.error(new Error('Sia Storage stream exceeds reviewed size'))
            else {
              eof = true
              releaseCounter()
              value.close()
            }
            return
          }
          if (stopped) return
          if (chunk.done) {
            eof = true
            releaseCounter()
            value.close()
            return
          }
          try {
            hash.update(chunk.value)
            value.enqueue(chunk.value)
          } catch (error) {
            // Forwarding is where the hash and the stream meet, so a failure here
            // is the source's to report: nothing of the commit can be named for it.
            readError = error
            value.error(error)
          }
        })()
        return pendingPull
      },
      cancel(reason) {
        return settle(reason)
      }
    },
    { highWaterMark: 0 }
  )
  return {
    stream,
    settle,
    failure: () => readError,
    consumed: () => counted.produced(),
    ended: () => eof,
    digest: () =>
      `sha256:${hash.digest().reduce((hex, byte) => hex + byte.toString(16).padStart(2, '0'), '')}` as const
  }
}

function matchedCount(added: number | bigint, consumed: number): boolean {
  return typeof added === 'bigint'
    ? added === BigInt(consumed)
    : added === consumed
}

export function createPackedWriter<Object extends WritableObject>(
  sdk: PackedSdkPort<Object>,
  /**
   * Told after a write commits.
   *
   * The session's inventory answers from its last scan until something writes, so
   * this is what makes the next question read the destination again.
   */
  commits: { onCommitted?: () => void } = {}
): OwnedPackedWriter {
  const objects = new Set<Object>()
  const uploads = new Set<ReturnType<typeof sdk.uploadPacked>>()
  let active = 0
  let disposed = false

  /**
   * Ports that refuse `onShardUploaded`.
   *
   * The option is typed by the installed SDK but only exists from a certain
   * build; a port that validates its options rejects it before anything is sent.
   * Progress is an observation, so a refusal costs the observation only. The port is
   * remembered, so the attempt is made once.
   */
  const withoutProgress = new WeakSet<PackedSdkPort<Object>>()

  function openUpload(
    options: UploadSdkOptions,
    payloadBytes: number,
    credit: (bytes: number) => void = () => {}
  ) {
    // The sink belongs to this app; the SDK sees only shard reports.
    const {
      onSending: _sink,
      meter: _meter,
      trace: _trace,
      ...sdkOptions
    } = options
    const shards = withoutProgress.has(sdk)
      ? undefined
      : sendingTracker(options, payloadBytes, credit)
    if (!shards) return sdk.uploadPacked(sdkOptions)
    try {
      return sdk.uploadPacked({ ...sdkOptions, onShardUploaded: shards })
    } catch (error) {
      // Thrown by the constructor, before a byte is read: safe to open again.
      if (!(error instanceof Error)) throw error
      if (
        !/unsupported packed configuration|invalid-input/i.test(error.message)
      )
        throw error
      withoutProgress.add(sdk)
      return sdk.uploadPacked(sdkOptions)
    }
  }

  /** Validates a reviewed draft, or returns the reason it cannot be written. */
  function preflight(metadata: PackedMetadataDraft): string | undefined {
    if (!Number.isSafeInteger(metadata.size) || metadata.size <= 0)
      return 'Unsupported Sia Storage file size'
    try {
      assertSiaMetadataDraft(metadata)
      return undefined
    } catch (error) {
      return messageOf(error)
    }
  }

  /**
   * How many objects may be recorded and pinned at once.
   *
   * A pin is two requests to the indexer per object and holds no bytes, so this is
   * a request count rather than a memory budget: the same four the upload pool runs
   * its own pins at, so the destination sees one figure for this work however it is
   * reached.
   */
  const pinPermit = createWritePool(() => PIN_PERMITS)

  /**
   * Records and pins one object, and answers how long that took.
   *
   * The two requests are the same whether the object came from a group or from a
   * copy of one file, so the permit is taken here rather than around a group's
   * tail: a limit that only covered groups would let single-file copies ask the
   * indexer past it. The milliseconds are measured inside the permit, so a wait for
   * one does not read as time the destination spent.
   */
  async function record(
    object: Object,
    metadata: PackedMetadataDraft,
    contentHash: `sha256:${string}`
  ): Promise<
    { ok: true; pinMs: number } | { ok: false; pinMs: number; failure: unknown }
  > {
    return pinPermit(async () => {
      const started = clock()
      try {
        const completed = encodeFileMetadata({ ...metadata, hash: contentHash })
        object.updateMetadata(Buffer.from(completed))
        await sdk.updateObjectMetadata(object)
        await sdk.pinObject(object)
        return { ok: true, pinMs: since(started) }
      } catch (failure) {
        // A refused pin still spent its time, and a run whose pins time out is the
        // run whose indexer time is worth reporting. `ok` is what says it was
        // refused: a port may reject with no value at all, and that value is what a
        // clean run has for a reason.
        // Told, not merely thrown: `new Error()` and an empty string are reasons
        // with nothing in them, and a blank reason is what a screen shows as nothing
        // at all.
        const said =
          failure !== undefined &&
          failure !== null &&
          messageOf(failure).trim() !== ''
        return {
          ok: false,
          pinMs: since(started),
          failure: said ? failure : new Error(REFUSED_WITHOUT_A_REASON)
        }
      }
    })
  }

  // Wall-clock per step, measured where the work happens. Rounded to whole
  // milliseconds: sub-millisecond noise is below what a person acts on.
  const clock = () =>
    typeof performance === 'object' ? performance.now() : Date.now()
  const since = (start: number) => Math.max(0, Math.round(clock() - start))
  return {
    /**
     * The account's numbers, stated once here.
     *
     * The SDK answers in bigints, and nothing above this boundary can render those:
     * the writer is where the record is turned into the figures a screen shows.
     */
    ...(sdk.account
      ? {
          account: async (): Promise<DestinationAccount> =>
            destinationAccountOf(await sdk.account!())
        }
      : {}),
    async writePacked(data, metadata, options): Promise<PackedWriteResult> {
      const ids: string[] = []
      const snapshot = { ...metadata }
      let settleSource = async (_reason: unknown): Promise<void> => {}
      // Declared here, outside the try, because the finally that ends it is in this
      // block. A span opened inside a narrower block cannot be closed from here.
      const commit = options.meter?.begin(
        STAGE.commit,
        {},
        options.trace ? { trace: options.trace } : undefined
      )
      active++
      try {
        if (disposed) throw new Error('Packed writer is disposed')
        const rejection = preflight(snapshot)
        if (rejection) throw new Error(rejection)
        const source = observeSource(data, snapshot.size)
        settleSource = source.settle
        const upload = openUpload(options, snapshot.size, (sent) =>
          commit?.sent(sent)
        )
        uploads.add(upload)
        const assemble = options.meter?.begin(
          STAGE.slabAssemble,
          {},
          options.trace ? { trace: options.trace } : undefined
        )
        const addStart = clock()
        let added: Awaited<ReturnType<typeof upload.add>>
        try {
          added = await upload.add(source.stream)
          assemble?.move(snapshot.size)
          // The commit is credited with the payload once it has been handed over,
          // so a write that failed before this point reports no bytes.
          commit?.move(snapshot.size)
        } finally {
          assemble?.end()
        }
        const addMs = since(addStart)
        uploads.delete(upload)
        const sealStart = clock()
        const originals = await upload.finalize()
        const sealMs = since(sealStart)
        for (const object of originals) objects.add(object)
        for (const object of originals) ids.push(object.id())
        if (originals.length !== 1)
          throw new Error(
            `Expected one packed object, received ${originals.length}`
          )
        const object = originals[0]!
        if (
          source.failure() ||
          !source.ended() ||
          source.consumed() !== snapshot.size ||
          !matchedCount(added, source.consumed())
        )
          throw new Error(
            'Sia Storage stream did not completely match the reviewed size'
          )
        const contentHash = source.digest()
        commits.onCommitted?.()
        const pinned = await record(object, snapshot, contentHash)
        // The object exists and is sealed, so a refusal keeps the id it was given and
        // the time the attempt took; only the record and the pin are missing.
        if (!pinned.ok)
          return {
            success: false,
            retryable: false,
            acknowledgedObjectIds: ids,
            timings: { addMs, sealMs, pinMs: pinned.pinMs },
            error: messageOf(pinned.failure)
          }
        const pinMs = pinned.pinMs
        return {
          success: true,
          objectId: ids[0]!,
          contentHash,
          timings: { addMs, sealMs, pinMs }
        }
      } catch (error) {
        // Cancellation is best effort: never replace the original failure or IDs.
        await settleSource(error).catch(() => {})
        // A refused admission never began: nothing was sent to any host.
        if (isAdmissionRejected(error))
          return {
            success: false,
            effect: 'not-committed',
            retryable: true,
            acknowledgedObjectIds: [],
            error: messageOf(error)
          }
        // Native finalize has no declared partial-object error contract. Never infer
        // ownership from error fields or retry an uncertain write automatically.
        return {
          success: false,
          retryable: false,
          acknowledgedObjectIds: ids,
          error: messageOf(error)
        }
      } finally {
        commit?.end()
        active--
      }
    },

    /**
     * One packed upload for several objects.
     *
     * A group is one commit: a failed finalize leaves no object for anyone in it,
     * and the SDK declares no partial-object contract, so the caller treats the whole
     * group as uncertain. Failures that stay per object are the ones the SDK declares
     * (a source that fails mid-add registers no object), plus per-object metadata and
     * pin failures after finalize.
     */
    async writeGroup(writes, options): Promise<readonly PackedWriteResult[]> {
      active++
      const outcomes: (PackedWriteResult | undefined)[] = writes.map(
        () => undefined
      )
      const sources: ReturnType<typeof observeSource>[] = []
      const started = new Set<number>()
      const addMs = new Map<number, number>()
      const seal = { ms: undefined as number | undefined }
      const decided = (index: number, result: PackedWriteResult) => {
        outcomes[index] = {
          ...result,
          timings: {
            ...(addMs.has(index) ? { addMs: addMs.get(index)! } : {}),
            ...(seal.ms === undefined ? {} : { sealMs: seal.ms }),
            ...(result.timings?.pinMs === undefined
              ? {}
              : { pinMs: result.timings.pinMs })
          }
        }
      }
      /**
       * The outcome for one write, or a loud failure when there is none.
       *
       * Every path in this group decides its index, so a missing one is a defect in
       * this function rather than a fact about the destination. Reported as a thrown
       * failure, which the caller turns into an uncertain block: the same answer a
       * commit that cannot say what it wrote gets.
       */
      const undecided = (index: number): PackedWriteResult => {
        const result = outcomes[index]
        if (result) return result
        throw new Error(
          `Sia Storage decided no outcome for ${writes[index]?.metadata.id ?? 'a file'}`
        )
      }
      // A refused admission never began, so nothing was sent. Anything else that
      // escapes from here has no declared contract, so it stays uncertain.
      const refuse = (error: unknown): PackedWriteResult =>
        isAdmissionRejected(error)
          ? {
              success: false,
              effect: 'not-committed',
              retryable: true,
              acknowledgedObjectIds: [],
              error: messageOf(error)
            }
          : {
              success: false,
              retryable: false,
              acknowledgedObjectIds: [],
              error: messageOf(error)
            }
      let atCommit = false
      try {
        if (disposed) throw new Error('Packed writer is disposed')
        // Reviewed drafts are checked before anything is sent. A draft the
        // destination cannot encode is that object's failure, not the group's.
        const pending: number[] = []
        for (const [index, write] of writes.entries()) {
          const rejection = preflight(write.metadata)
          if (rejection)
            decided(index, {
              success: false,
              effect: 'not-committed',
              retryable: false,
              acknowledgedObjectIds: [],
              error: rejection
            })
          else pending.push(index)
        }
        if (!pending.length) return writes.map((_, index) => undecided(index))

        /**
         * Gives up on the group before a commit point.
         *
         * The SDK registers an object for every `add` that returns, whatever it
         * took, so a group that has taken a byte count it cannot account for
         * cannot seal the rest: finalize would hand back an object no file owns,
         * and its count would fail the whole bin.
         */
        const abandon = async (
          blamed: number,
          error: string
        ): Promise<readonly PackedWriteResult[]> => {
          for (const index of pending) {
            if (outcomes[index]) continue
            decided(index, {
              success: false,
              effect: 'not-committed',
              // A file whose own stream disagreed with the size the review recorded
              // cannot be written by retrying it: its bytes are the same bytes, so a
              // retry seals an object and fails the count after finalize.
              retryable: index !== blamed,
              acknowledgedObjectIds: [],
              error:
                index === blamed
                  ? error
                  : 'Nothing was written for this file: another file in its commit did not match its reviewed size'
            })
          }
          for (const [index, write] of writes.entries()) {
            if (started.has(index)) continue
            // oxlint-disable-next-line no-await-in-loop
            await write.data.cancel(error).catch(() => {})
          }
          return writes.map((_, index) => undecided(index))
        }

        const payload = pending.reduce(
          (total, index) => total + writes[index]!.metadata.size,
          0
        )
        const upload = openUpload(options, payload, (sent) =>
          commit?.sent(sent)
        )
        uploads.add(upload)
        // Finalize consumes the handle, including when it rejects. Until it is called
        // the buffers are still this writer's to release.
        let committed = false
        const accepted: {
          index: number
          source: ReturnType<typeof observeSource>
        }[] = []
        const commit = options.meter?.begin(
          STAGE.commit,
          {},
          options.trace ? { trace: options.trace } : undefined
        )
        let carried = 0
        try {
          for (const index of pending) {
            const write = writes[index]!
            const source = observeSource(write.data, write.metadata.size)
            sources.push(source)
            started.add(index)
            let consumed: number | bigint
            // One assembly per file, so its trace is that file rather than the
            // group: two files of one size would otherwise arrive under one
            // identity and one of them would be dropped as a copy. The file's own
            // trace joins the read that fetched it, and the metadata id is the
            // identity the destination gave it when the caller had no trace.
            const assemble = options.meter?.begin(
              STAGE.slabAssemble,
              {},
              { trace: write.trace ?? write.metadata.id }
            )
            const addStart = clock()
            try {
              // Serial by design: one upload, sources added in the order reviewed.
              // oxlint-disable-next-line no-await-in-loop
              consumed = await upload.add(source.stream)
              assemble?.move(write.metadata.size)
              assemble?.end()
            } catch (error) {
              assemble?.end()
              // The SDK registers no object for a failed add, and drops the bytes
              // it had buffered but not committed. That is this object's failure;
              // the packer is still usable, so the rest of the group continues.
              if (!source.failure()) throw error
              const failure =
                source.failure() instanceof Error
                  ? (source.failure() as Error).message
                  : String(source.failure())
              // The source cannot be read again, so it is released here rather than
              // left locked for the rest of the group.
              // oxlint-disable-next-line no-await-in-loop
              await source.settle(failure).catch(() => {})
              decided(index, {
                success: false,
                effect: 'not-committed',
                retryable: true,
                acknowledgedObjectIds: [],
                error: failure
              })
              continue
            }
            if (
              source.failure() ||
              !source.ended() ||
              source.consumed() !== write.metadata.size ||
              !matchedCount(consumed, source.consumed())
            ) {
              const mismatch =
                'Sia Storage stream did not completely match the reviewed size'
              // oxlint-disable-next-line no-await-in-loop
              await source.settle(mismatch).catch(() => {})
              // oxlint-disable-next-line no-await-in-loop
              return await abandon(index, mismatch)
            }
            addMs.set(index, since(addStart))
            carried += write.metadata.size
            accepted.push({ index, source })
          }
          // Finalize is the commit. Once it is called, a failure is nobody's
          // individual outcome: no file can be pointed to, so it leaves this
          // function as a failed commit and the caller reports the block.
          // Nothing was accepted, so there is nothing to seal: every item
          // already has its own refusal and no commit exists to fail.
          if (!accepted.length)
            return writes.map((_, index) => undecided(index))
          // The commit is credited with what the upload took, not with what the
          // group was asked to take.
          commit?.move(carried)
          atCommit = true
          let originals: Object[]
          const sealStart = clock()
          committed = true
          try {
            originals = await upload.finalize()
            seal.ms = since(sealStart)
          } catch (error) {
            seal.ms = since(sealStart)
            for (const source of sources) {
              // oxlint-disable-next-line no-await-in-loop
              await source.settle(error).catch(() => {})
            }
            throw error
          }
          for (const object of originals) objects.add(object)
          if (originals.length !== accepted.length)
            throw new Error(
              `Expected ${accepted.length} packed objects, received ${originals.length}`
            )
          commits.onCommitted?.()
          // The tail is per object: two round trips to the indexer to record the
          // file and pin it. Nothing about it is width-bound, so it runs at the
          // count `@lumeweb/sia-upload-pool` runs its own pins at rather than one
          // after another, and a library of small files pays its latency four ways
          // instead of every time.
          const pinning = accepted.map((entry, position) => {
            const object = originals[position]!
            return (async () => {
              const { index, source } = entry
              // The object is named once, and the name it gave is what a failure
              // reports: asking again inside the refusal would let a handle that
              // cannot name itself leave this index without an answer at all.
              let objectId: string | undefined
              try {
                objectId = object.id()
                const contentHash = source.digest()
                const pinned = await record(
                  object,
                  writes[index]!.metadata,
                  contentHash
                )
                const timings = { pinMs: pinned.pinMs }
                if (!pinned.ok)
                  // The object exists and is sealed; only its metadata or pin
                  // failed. Record the ID so nobody can mistake this for a write
                  // that never happened, and the time the attempt took.
                  decided(index, {
                    success: false,
                    retryable: false,
                    acknowledgedObjectIds: objectId ? [objectId] : [],
                    timings,
                    error: messageOf(pinned.failure)
                  })
                else
                  decided(index, {
                    success: true,
                    objectId,
                    contentHash,
                    timings
                  })
              } catch (error) {
                // Nothing reached a pin, so there is no pin time to report.
                decided(index, {
                  success: false,
                  retryable: false,
                  acknowledgedObjectIds: objectId ? [objectId] : [],
                  error: messageOf(error)
                })
              }
            })()
          })
          // `allSettled` rather than `all`: every task decides its own index on both
          // of its paths, so nothing is expected to reject, and one that did must not
          // take the other objects' answers with it. The list is checked below, which
          // is what turns a task that decided nothing into a failure rather than a
          // silent hole.
          await Promise.allSettled(pinning)
        } finally {
          if (!committed) {
            try {
              upload.cancel?.()
            } catch {
              /* Releasing is best effort; the group's outcome is already decided. */
            }
            try {
              upload.free?.()
            } catch {
              /* Releasing is best effort; the group's outcome is already decided. */
            }
          }
          uploads.delete(upload)
          commit?.end()
        }
        return writes.map((_, index) => undecided(index))
      } catch (error) {
        // Nothing reached a commit point: refusing the group as a whole is the
        // only answer the SDK supports, so no per-object outcome is invented. Every source
        // is released, including the ones this group never reached.
        for (const source of sources) {
          // oxlint-disable-next-line no-await-in-loop
          await source.settle(error).catch(() => {})
        }
        for (const [index, write] of writes.entries()) {
          if (started.has(index)) continue
          // oxlint-disable-next-line no-await-in-loop
          await write.data.cancel(error).catch(() => {})
        }
        // A failure after the commit point is the commit's, not per file: the
        // caller must be able to report it as one block.
        if (atCommit) throw error
        const result = refuse(error)
        return writes.map((_, index) => outcomes[index] ?? result)
      } finally {
        active--
      }
    },

    dispose() {
      if (active) throw new Error('Packed writer is busy')
      if (disposed) return
      disposed = true
      const errors: unknown[] = []
      for (const upload of uploads) {
        try {
          upload.cancel?.()
        } catch (error) {
          errors.push(error)
        }
        try {
          upload.free?.()
        } catch (error) {
          errors.push(error)
        }
      }
      for (const object of objects) {
        try {
          object.free?.()
        } catch (error) {
          errors.push(error)
        }
      }
      uploads.clear()
      objects.clear()
      if (errors.length)
        throw new AggregateError(errors, 'Native child cleanup failed')
    }
  }
}
