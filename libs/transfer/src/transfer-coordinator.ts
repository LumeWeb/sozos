/** One role-neutral leased execution boundary; no compatibility DTO or second ledger. */
import type { Storage } from 'unstorage'
import {
  readStoredCheckpoint,
  isFinishedReview,
  parseTransferPlan,
  reviewFinishedKey,
  writeStoredCheckpoint
} from '@sozos/persist'
import {
  delay,
  ItemState,
  messageOf,
  PlanMechanism,
  type FileTransferItem,
  Placement,
  SelectionKind,
  validBinding,
  sameBinding,
  type TransferPlan,
  type TransferItem,
  type ObjectTransferItem,
  type ByteTransferPlan,
  type ReferenceTransferPlan,
  type FileResource,
  type Meter,
  type PlannedFileMetadata,
  type FileMetadata,
  type FileReader,
  type FileWriter,
  type ObservedDestinationFile,
  type ReferenceCopyClient,
  type ReferencePolicy,
  type TransferCheckpoint,
  type TransferSnapshot,
  ExecutionStatus,
  type SendingProgress,
  type WriteOptions,
  type WriteResult,
  type GroupedWrite,
  type GroupedWriteOutcome,
  type ItemTimings,
  NOT_COMMITTED,
  OUTCOME,
  isSourceReadFailure,
  isSettledSkip
} from '@sozos/contracts'
import { getLogger } from '@logtape/logtape'
import { reviewedIntent, assertReviewedFiles } from './reviewed-intent'
import { freesSpaceOnCommit, planWriteGroups } from './grouping'
import { compareText } from './order'
import type { JobLease, HeldJobLease } from './lease'
import { hostOf, measureRead, noMeter } from '@sozos/cloud'
const log = getLogger(['sozos', 'transfer'])

interface Operation {
  mechanism: PlanMechanism
  verify(plan: TransferPlan): Promise<void>
  inspect(plan: TransferPlan, item: TransferItem): Promise<void>
  read?(item: TransferItem): Promise<ReadableStream<Uint8Array>>
  transfer(
    plan: TransferPlan,
    item: TransferItem,
    stream?: ReadableStream<Uint8Array>,
    recordUploaded?: (
      result: WriteResult & { success: true; objectId: string }
    ) => Promise<void>
  ): Promise<WriteResult>
  /** One destination commit for several plain copies; absent when it cannot pack. */
  transferGroup?(
    plan: TransferPlan,
    items: readonly TransferItem[],
    open: (item: TransferItem) => Promise<ReadableStream<Uint8Array>>,
    staged: ReadonlyMap<string, FileMetadata>
  ): Promise<readonly WriteResult[]>
  /** First half of a grouped replacement: verify and stamp, writing nothing. */
  stageGroupedReplacement?(
    item: TransferItem
  ): Promise<{ metadata: FileMetadata } | { refused: string }>
  /** Second half: remove the replaced object, only after the copy was confirmed. */
  finishGroupedReplacement?(
    item: TransferItem,
    objectId: string
  ): Promise<{ ok: true } | { error: string }>
}
/**
 * What one item's run amounted to, as the caller reads it.
 *
 * A projection of the item: `success` is `outcome.kind === OUTCOME.committed`, and the
 * rest is copied. Nothing stores it. The item is the durable record, and a result
 * written beside it would repeat the same fact.
 */
export interface TransferItemResult {
  item: TransferItem
  success: boolean
  error?: string | undefined
  objectId?: string | undefined
}

/**
 * The revision the review recorded, as a reader receives it.
 *
 * Absent when the source records no revision, so a reader is not asked to check a
 * value that does not exist.
 */
function readExpectation(file: FileResource): { revision: string } | undefined {
  return file.revision === undefined ? undefined : { revision: file.revision }
}
function fileOf(item: TransferItem): FileResource {
  if (item.selection.kind !== SelectionKind.File)
    throw new Error('File selection required')
  return item.selection.file
}
function objectOf(item: TransferItem): ObjectTransferItem['selection'] {
  if (item.selection.kind !== SelectionKind.Object)
    throw new Error('Object selection required')
  return item.selection
}
function resourceSize(item: TransferItem) {
  return item.selection.kind === SelectionKind.File
    ? item.selection.file.size
    : item.selection.object.size
}
/** The reviewed paths, for the checks that ask whether a choice names one of them. */
function reviewedPaths(plan: ByteTransferPlan): Set<string> {
  return new Set(plan.items.map((item) => item.selection.file.path))
}

/**
 * Whether every choice names a reviewed file.
 *
 * Asked once per choice and answered from a set: scanning the plan per choice makes
 * a decision about thousands of conflicts quadratic, and a press that takes a third
 * of a second on the main thread is a press somebody notices.
 */
function everyChoiceReviewed<T>(
  choices: readonly T[],
  pathOfChoice: (choice: T) => string,
  reviewed: ByteTransferPlan
): boolean {
  const paths = reviewedPaths(reviewed)
  return choices.every((choice) => paths.has(pathOfChoice(choice)))
}

/**
 * How many reviewed files are inspected at once.
 *
 * Every inspection holds an open stream on the source for the length of one sample,
 * so a selection of thousands asked for all at once opens thousands of them. A
 * browser's file handles are the limit there, and it reports having run out with an
 * error of its own that names neither a file nor a cause. A sample is small and
 * independent, so a few run together and the rest wait their turn.
 */
export const INSPECTION_READS = 8

/**
 * How many refusals in a row mean the source has stopped answering.
 *
 * Two pools: a single pool is the smallest evidence that nothing is coming back, and
 * the second is what a walk in flight would have asked next, so a refusal that was
 * about one file has a chance to be followed by a read before the review ends.
 */
export const REFUSAL_RUN = 2 * INSPECTION_READS

/** What the walk knows about one entry: not asked yet, read, or refused. */
const READ = 1
const REFUSED = 2

/**
 * How many entries around this one the source refused without a read in between.
 *
 * Only settled neighbours count, so an entry still being read ends a run: a file in
 * flight might be the read that proves the source is answering. The count stops at
 * `REFUSAL_RUN`, which is all the caller needs.
 */
function refusalRun(settled: Uint8Array, index: number): number {
  let run = 1
  for (
    let at = index - 1;
    at >= 0 && settled[at] === REFUSED && run < REFUSAL_RUN;
    at--
  )
    run++
  for (
    let at = index + 1;
    at < settled.length && settled[at] === REFUSED && run < REFUSAL_RUN;
    at++
  )
    run++
  return run
}

/** Runs `work` over every entry with at most `limit` in flight, in order. */
async function mapBounded<T, R>(
  entries: readonly T[],
  limit: number,
  work: (entry: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(entries.length)
  let next = 0
  let stopped = false
  const worker = async () => {
    for (;;) {
      // One entry that fails ends the call, so the reads still queued behind it
      // are reads the source opens for a plan nobody will see.
      if (stopped) return
      const index = next++
      if (index >= entries.length) return
      try {
        // The next entry is taken only once this one settles, which is what makes the
        // limit a limit: awaiting every entry together is the shape that opens one
        // stream per file and exhausts the browser's handles.
        // oxlint-disable-next-line no-await-in-loop -- bounded concurrency runs one entry per worker at a time
        results[index] = await work(entries[index]!)
      } catch (cause) {
        stopped = true
        throw cause
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, entries.length) }, worker)
  )
  return results
}

/**
 * Replaces a conversion's planning bound with the length it produces.
 *
 * A source that converts a native document cannot report a length it has not
 * produced, and the destination rejects a stream that disagrees with the reviewed
 * size. Measuring before review lets the plan, the grouping and the progress totals
 * use one real number for every file.
 *
 * One at a time: each measurement holds a whole conversion in memory, and a source
 * rate limit is easier to respect than to discover.
 */
async function measureConversions(
  reader: Pick<FileReader, 'measureFile'>,
  files: readonly FileResource[],
  signal?: AbortSignal
): Promise<FileResource[]> {
  const selected = structuredClone(files) as FileResource[]
  /* oxlint-disable no-await-in-loop -- one source read per reviewed file: a provider counts requests, and this runs before any copy */
  for (const [index, file] of selected.entries()) {
    if (!file.converted) continue
    if (signal?.aborted) throw new Error('Preparation cancelled')
    if (typeof reader.measureFile !== 'function')
      throw new Error(
        `${file.path} is converted by its source, and that source cannot prepare its bytes for review`
      )
    const size = await reader.measureFile(file.id, signal)
    if (signal?.aborted) throw new Error('Preparation cancelled')
    if (!Number.isSafeInteger(size) || size <= 0)
      throw new Error(`${file.path} produced no bytes to import`)
    selected[index] = { ...file, size: size as FileResource['size'] }
  }
  /* oxlint-enable no-await-in-loop */
  return selected
}
/** Count only bytes requested by the writer; forward cancellation to the cloud stream. */
function observeRead(
  data: ReadableStream<Uint8Array>,
  onChunk: (size: number) => void
) {
  const reader = data.getReader()
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | undefined
  let released = false
  let stopped = false
  let settlement: Promise<void> | undefined
  const release = () => {
    if (released) return
    released = true
    reader.releaseLock()
  }
  const cancel = (reason: unknown) => {
    if (released) return Promise.resolve()
    stopped = true
    settlement ??= (async () => {
      try {
        await reader.cancel(reason)
      } finally {
        await pending?.catch(() => {})
        release()
      }
    })()
    return settlement
  }
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        pending = reader.read()
        try {
          const part = await pending
          if (stopped) return
          if (part.done) {
            release()
            controller.close()
          } else {
            controller.enqueue(part.value)
            onChunk(part.value.byteLength)
          }
        } catch (error) {
          if (!stopped) controller.error(error)
          await cancel(error).catch(() => {})
        }
      },
      cancel
    },
    { highWaterMark: 0 }
  )
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}
export function itemOutcome(item: TransferItem) {
  if (item.outcome) return item.outcome.kind
  if (item.state === ItemState.Completed) return 'committed'
  if (item.attemptId || item.objectId || item.acknowledgedObjectIds?.length)
    return 'unknown'
  if (item.state === ItemState.InProgress || item.state === ItemState.Failed)
    return 'unknown'
  if (item.state === ItemState.Skipped) return 'known-not-committed'
  if (item.retryable === false) return 'unknown'
  return undefined
}
const outcome = itemOutcome
export function isRunnableItem(item: TransferItem): boolean {
  const prior = itemOutcome(item)
  return (
    (prior === undefined && item.state === ItemState.Pending) ||
    (item.state === ItemState.Failed &&
      item.outcome?.kind === OUTCOME.knownNotCommitted &&
      item.retryable === true)
  )
}
function sameVersionIds(
  left: readonly string[],
  right: readonly string[]
): boolean {
  return (
    left.length === right.length &&
    left.every((id, index) => id === right[index])
  )
}
function observedVersionIds(
  observed: readonly ObservedDestinationFile[],
  path: string
): string[] {
  if (
    !Array.isArray(observed) ||
    !observed.length ||
    observed.some(
      (entry) =>
        entry.path !== path || typeof entry.id !== 'string' || !entry.id
    )
  )
    throw new Error(
      `Destination versions changed at ${path}. Review them again.`
    )
  const ids = observed.map((entry) => entry.id).sort(compareText)
  if (new Set(ids).size !== ids.length)
    throw new Error(`Invalid destination version inventory at ${path}`)
  return ids
}
function status(plan: TransferPlan, stopped = false): ExecutionStatus {
  if (plan.items.some((i) => outcome(i) === OUTCOME.unknown))
    return ExecutionStatus.NeedsReconciliation
  if (
    plan.items.some((i) => outcome(i) === undefined) ||
    (stopped && plan.items.some((i) => outcome(i) !== OUTCOME.committed))
  )
    return ExecutionStatus.Interrupted
  return plan.items.every((i) => outcome(i) === OUTCOME.committed)
    ? ExecutionStatus.Completed
    : ExecutionStatus.CompletedWithErrors
}
/** Identity of the persisted part of an item, without serialising the plan. */
function itemFingerprint(item: TransferItem): string {
  return [
    item.state,
    item.retryCount,
    item.attemptId ?? '',
    item.objectId ?? '',
    (item.acknowledgedObjectIds ?? []).join(','),
    item.outcome?.kind ?? '',
    item.outcome?.kind === OUTCOME.knownNotCommitted ? item.outcome.reason : '',
    item.retryable === undefined ? '' : String(item.retryable),
    item.error ?? '',
    item.receipt ? `${item.receipt.metadataId}:${item.receipt.contentHash}` : ''
  ].join('\u0000')
}
export class TransferCoordinator {
  #active = false
  #concurrency = 1
  #rails = 1
  #paused = false
  #stopped = false
  #snapshot?: TransferSnapshot
  /** Live bytes read per in-flight item; the sum is what progress reports. */
  #readBytes = new Map<string, number>()
  /**
   * Where this run's timing goes, read when a read happens.
   *
   * A getter rather than a meter, because a decision to measure can be made after
   * the engine exists and a value read at construction would pin it to the answer
   * of that moment.
   */
  #meter: () => Meter | undefined = () => undefined
  #runStartedAt: number | undefined
  /** Bytes the plan had already committed when this run began, which are not its pace. */
  #committedAtStart = 0
  /* Where an item's time went. Timing details are observation, not proof of arrival. */
  #timings = new Map<string, ItemTimings>()
  #itemStart = new Map<string, number>()
  #readDone = new Map<string, number>()
  #lastReadPublish = 0
  /** Reviewed authority captured for the running job; cleared when idle so
   * review-phase choices may legitimately change selections. */
  #jobId?: string
  /** The plan record has to be written: a new job, or review-phase choices
   * that live in the plan. */
  #writePlan = false
  #savedItems = new Map<number, string>()
  /** The reviewed intent of the job this coordinator is running, and its id. */
  #runIntent?: { id: string; intent: string }
  /** The job whose live progress the maps below hold. One transfer runs at a time. */
  #progressJob: string | undefined
  /** Binding re-checks are periodic, not per file. */
  #lastVerifyAt = 0
  #itemsSinceVerify = 0
  /** Saves run in sequence, so an older snapshot cannot land after a newer one. */
  #saveChain: Promise<void> = Promise.resolve()
  #listeners = new Set<(snapshot: TransferSnapshot) => unknown>()
  /** The commit in flight, as last reported by the destination. */
  #sendingBlocks = new Map<string, SendingProgress>()
  #sendingPublished = new Map<string, number>()
  #reviewDescriptions: Promise<void> = Promise.resolve()
  /** Fills a destination commit; absent means every item writes on its own. */
  #grouping?: { maxBytes: number; maxItems: number }
  constructor(
    private storage: Storage,
    private lease: JobLease,
    options: {
      /** Where this run's timing goes, read when a read happens. */
      meter?: () => Meter | undefined
      concurrency?: number
      /** Enables grouped writes for destinations that advertise them. */
      grouping?: { maxBytes: number; maxItems: number }
      /**
       * Commits allowed in flight at once, from the device budget.
       *
       * Two rails overlap the seal of one block with the fill of the next, which is
       * where the wait is.
       */
      rails?: number
    } = {}
  ) {
    const grouping = options.grouping
    if (
      grouping &&
      Number.isFinite(grouping.maxBytes) &&
      grouping.maxBytes > 0 &&
      Number.isSafeInteger(grouping.maxItems) &&
      grouping.maxItems > 0
    )
      this.#grouping = {
        maxBytes: Math.floor(grouping.maxBytes),
        maxItems: grouping.maxItems
      }
    this.#meter = options.meter ?? (() => undefined)
    const requested = Math.floor(options.concurrency ?? 1)
    // The caller owns the lane count: it derives it from the device and the
    // destination's cost per upload. Only nonsense is corrected here.
    this.#concurrency = Number.isSafeInteger(requested)
      ? Math.max(1, requested)
      : 1
    const rails = Math.floor(options.rails ?? 1)
    this.#rails = Number.isSafeInteger(rails) ? Math.max(1, rails) : 1
  }
  getSnapshot() {
    return this.#snapshot
  }
  isActive() {
    return this.#active
  }
  subscribe(callback: (snapshot: TransferSnapshot) => unknown) {
    this.#listeners.add(callback)
    return () => {
      this.#listeners.delete(callback)
    }
  }
  pause() {
    if (this.#active) this.#paused = true
  }
  continue() {
    this.#paused = false
  }
  interrupt() {
    this.#stopped = true
    this.#paused = false
  }
  /** Whether this coordinator's live progress describes this plan. */
  #owns(plan: TransferPlan): boolean {
    return this.#progressJob === plan.id
  }
  /**
   * The rate a person is shown, measured rather than assumed.
   *
   * Bytes counted are the ones the source actually handed over, so the figure is
   * what the copy has moved, and a run that has moved nothing reports nothing.
   */
  #rate(committed: number): number {
    if (this.#runStartedAt === undefined) return 0
    // The files already committed moved their bytes, and a file still reading has
    // its own count, so the figure states the pace rather than falling to zero
    // whenever one file settles before the next begins.
    let bytes = committed - this.#committedAtStart
    for (const read of this.#readBytes.values())
      bytes = Math.max(bytes, 0) + read
    if (bytes <= 0) return 0
    const seconds = (this.#clock() - this.#runStartedAt) / 1000
    return seconds > 0 ? Math.round(bytes / seconds) : 0
  }

  #view(
    plan: TransferPlan,
    state: ExecutionStatus,
    durable: boolean,
    warning?: string
  ): TransferSnapshot {
    const committed = plan.items.filter((i) => outcome(i) === OUTCOME.committed)
    return {
      plan,
      status: state,
      durable,
      ...(warning === undefined ? {} : { warning }),
      progress: {
        completedCount: committed.length,
        failedCount: plan.items.filter((i) => i.state === ItemState.Failed)
          .length,
        skippedCount: plan.items.filter((i) => i.state === ItemState.Skipped)
          .length,
        pendingCount: plan.items.filter(
          (i) =>
            i.state === ItemState.Pending || i.state === ItemState.InProgress
        ).length,
        unknownCount: plan.items.filter(
          (i) => i.state === ItemState.Failed && outcome(i) === OUTCOME.unknown
        ).length,
        ...(this.#owns(plan) && this.#sendingBlocks.size
          ? {
              sending: [...this.#sendingBlocks.values()][0],
              ...(this.#sendingBlocks.size > 1
                ? { sendingBlocks: [...this.#sendingBlocks.values()] }
                : {})
            }
          : {}),
        ...(this.#owns(plan) && this.#timings.size
          ? { timings: Object.fromEntries(this.#timings) }
          : {}),
        bytesTransferred:
          plan.mechanism === PlanMechanism.Reference
            ? 0
            : committed.reduce((n, i) => n + resourceSize(i), 0),
        totalBytes: plan.totalSize,
        transferRate:
          plan.mechanism === PlanMechanism.Bytes
            ? this.#rate(committed.reduce((n, i) => n + resourceSize(i), 0))
            : 0
      }
    }
  }
  /**
   * The block being sent, published at a reduced rate.
   *
   * The SDK reports every part. A listener needs the shape of the wait, so publishes
   * are paced, and a finished commit clears the value.
   */
  #reportSending(
    plan: TransferPlan,
    key: string,
    members: readonly string[] | undefined,
    progress: SendingProgress
  ) {
    // This value describes the block, so it holds the block's fields: one bar covers
    // the whole commit, and the files sharing it are listed.
    this.#sendingBlocks.set(
      key,
      members ? { ...progress, itemIds: members } : progress
    )
    const now = Date.now()
    const done = progress.parts >= progress.totalParts
    const published = this.#sendingPublished.get(key) ?? 0
    if (!done && now - published < 400) return
    this.#sendingPublished.set(key, now)
    this.#publish(plan, ExecutionStatus.Running, false)
  }
  /**
   * With no observer, nothing is reported. Progress exists for the screen, and a
   * headless run does not pay for it.
   */
  #sendingReporter(
    plan: TransferPlan,
    key: string,
    members?: readonly string[]
  ): WriteOptions | undefined {
    if (!this.#listeners.size) return undefined
    return {
      onSending: (progress) => this.#reportSending(plan, key, members, progress)
    }
  }
  /** The last commit nobody could confirm, kept so the terminal snapshot says it too. */
  #blockFailure: { count: number; itemIds: string[] } | undefined
  #clock(): number {
    return typeof performance === 'object' ? performance.now() : Date.now()
  }
  /**
   * Blocks in flight, keyed by the commit they belong to.
   *
   * One rail gives one block and two rails give two, each with its own bar.
   */
  #clearSending(key?: string) {
    if (key === undefined) {
      this.#sendingBlocks.clear()
      this.#sendingPublished.clear()
      return
    }
    this.#sendingBlocks.delete(key)
    this.#sendingPublished.delete(key)
  }
  /**
   * Frozen snapshots, sharing the entries that did not change.
   *
   * A publish happens per settled file and per read report, so copying the whole plan
   * each time costs the plan's size per file. Entries are frozen once and reused while
   * their content is unchanged: the arrays are new, the entries behind them are not.
   */
  #frozenItems = new Map<string, { key: string; item: TransferItem }>()
  #itemKey(item: TransferItem): string {
    return JSON.stringify([
      item.state,
      item.outcome,
      item.error,
      item.objectId,
      item.acknowledgedObjectIds,
      item.retryable,
      item.retryCount,
      item.attemptId,
      item.receipt
    ])
  }
  #frozenPlan<T extends TransferPlan>(plan: T): T {
    const items = plan.items.map((item) => {
      const key = this.#itemKey(item)
      const cached = this.#frozenItems.get(item.id)
      if (cached?.key === key) return cached.item
      const frozen = freeze(structuredClone(item))
      this.#frozenItems.set(item.id, { key, item: frozen })
      return frozen
    })
    // The plan's own fields are small values; only the entries are worth caching.
    const shell = Object.fromEntries(
      Object.entries(plan).filter(([field]) => field !== 'items')
    )
    return freeze({
      ...structuredClone(shell),
      items
    }) as T
  }
  #freezeView(view: TransferSnapshot): TransferSnapshot {
    const { plan, progress, ...rest } = view
    return freeze({
      ...structuredClone(rest),
      plan: this.#frozenPlan(plan),
      progress: freeze(structuredClone(progress))
    })
  }
  #publish(
    plan: TransferPlan,
    state: ExecutionStatus,
    durable = true,
    warning?: string,
    blockFailure?: { count: number; itemIds: string[] }
  ) {
    const view = this.#view(plan, state, durable, warning)
    if (blockFailure) this.#blockFailure = blockFailure
    // Only the transfer being executed reports its block and its reads here. A review
    // prepared beside it describes nothing yet, and a person reading it would be told
    // about files they did not select.
    const owns = this.#owns(plan)
    if (owns && this.#blockFailure)
      view.progress.blockFailure = this.#blockFailure
    if (owns && state === ExecutionStatus.Running && this.#readBytes.size)
      view.progress.reading = Object.fromEntries(this.#readBytes)
    this.#snapshot = this.#freezeView(view)
    for (const listener of this.#listeners) {
      try {
        void Promise.resolve(listener(this.#snapshot)).catch(() => {})
      } catch {
        /* An observer receives progress and controls nothing. */
      }
    }
  }
  async #save(plan: TransferPlan, state: ExecutionStatus, held: HeldJobLease) {
    held.assertHeld()
    if (held.lost.aborted) throw new Error('Transfer lease lost')
    // In sequence, so an older snapshot cannot land after a newer one.
    const run = this.#saveChain.then(() => this.#saveNow(plan, state, held))
    this.#saveChain = run.then(
      () => {},
      () => {}
    )
    return run
  }
  async #saveNow(
    plan: TransferPlan,
    state: ExecutionStatus,
    held: HeldJobLease
  ) {
    // One existence probe replaces a checkpoint read and parse per save. The
    // reviewed intent is immutable, so the in-memory copy answers the same question.
    if (
      state !== ExecutionStatus.Ready &&
      !(await this.storage.hasItem(`transfer:${plan.id}`))
    )
      throw new Error(
        'The saved import could not be found. Check your Sia app before trying again.'
      )
    // Only the plan being executed is held to the intent it started with: another job
    // may be prepared and saved while this one runs.
    const running = this.#runIntent
    if (
      this.#active &&
      running?.id === plan.id &&
      reviewedIntent(plan) !== running.intent
    )
      throw new Error('Saved transfer changed since review before persistence')
    await this.#persist(plan, state)
    held.assertHeld()
    if (held.lost.aborted) throw new Error('Transfer lease lost')
  }
  /** Adopts a loaded checkpoint and its durable item records, so a resume saves
   * only what changed. */
  async #attach(cp: TransferCheckpoint) {
    // The plan being adopted is a new snapshot of the review: a published entry may
    // hold an older selection, and its state alone does not say so.
    this.#frozenItems.clear()
    this.#jobId = cp.plan.id
    this.#writePlan = false
    this.#savedItems.clear()
    cp.plan.items.forEach((item, index) =>
      this.#savedItems.set(index, itemFingerprint(item))
    )
  }
  /** Durable save: the reviewed plan once, then only the records that changed. */
  async #persist(plan: TransferPlan, state: ExecutionStatus) {
    if (this.#jobId !== plan.id) {
      // One coordinator may prepare several jobs; bookkeeping is per job.
      this.#jobId = plan.id
      this.#writePlan = true
      this.#savedItems.clear()
    }
    // Fingerprints commit only after the write lands, so a failed save leaves
    // the same record dirty and the durable intent intact.
    const dirty: number[] = []
    const pending = new Map<number, string>()
    plan.items.forEach((item, index) => {
      const fingerprint = itemFingerprint(item)
      if (this.#savedItems.get(index) === fingerprint) return
      pending.set(index, fingerprint)
      dirty.push(index)
    })
    await writeStoredCheckpoint(this.storage, {
      status: state,
      plan,
      writePlan: this.#writePlan,
      dirty
    })
    for (const [index, fingerprint] of pending)
      this.#savedItems.set(index, fingerprint)
    this.#writePlan = false
    this.#publish(plan, state)
  }
  async #wait(plan: TransferPlan, held: HeldJobLease) {
    if (this.#paused) {
      await this.#save(plan, ExecutionStatus.Paused, held)
      this.#publish(plan, ExecutionStatus.Paused)
    }
    /* oxlint-disable no-await-in-loop -- a pause is a poll: the loop waits on
       the flag it reads, so there is nothing to run beside it. */
    while (this.#paused && !this.#stopped) {
      held.assertHeld()
      if (held.lost.aborted) throw new Error('Transfer lease lost')
      await delay(25)
    }
    /* oxlint-enable no-await-in-loop */
    return !this.#stopped
  }

  /** Close a reviewed byte job locally when nothing remains to copy or reconcile. */
  async finishWithoutWrites(input: ByteTransferPlan): Promise<void> {
    if (this.#active) throw new Error('Transfer already in progress')
    const reviewed = parseTransferPlan(input)
    if (reviewed.mechanism !== PlanMechanism.Bytes)
      throw new Error('Byte transfer required')
    await this.lease.withExclusive(reviewed.id, async (held) => {
      const cp = await readStoredCheckpoint(this.storage, reviewed.id)
      if (
        !cp ||
        cp.plan.mechanism !== PlanMechanism.Bytes ||
        reviewedIntent(cp.plan) !== reviewedIntent(reviewed)
      )
        throw new Error('Saved transfer changed since review')
      // A file the source would not read is as settled as a collision the person
      // chose: neither leaves anything for a run, so a review of only those is
      // finished rather than refused for want of items.
      if (
        !cp.plan.items.length ||
        cp.plan.items.some(
          (item) => item.state !== ItemState.Completed && !isSettledSkip(item)
        )
      )
        throw new Error('Unresolved files still need review before finishing')
      held.assertHeld()
      if (held.lost.aborted) throw new Error('Transfer lease lost')
      await this.storage.setItem(reviewFinishedKey(reviewed.id), {
        version: 1,
        jobId: reviewed.id
      })
      held.assertHeld()
      if (held.lost.aborted) throw new Error('Transfer lease lost')
    })
  }

  /** Records an explicit non-write decision before execution. An item with an attempt keeps its outcome. */
  async setCollisionSkips(
    input: ByteTransferPlan,
    paths: readonly string[]
  ): Promise<ByteTransferPlan> {
    if (this.#active) throw new Error('Transfer already in progress')
    const reviewed = parseTransferPlan(input)
    if (reviewed.mechanism !== PlanMechanism.Bytes)
      throw new Error('Byte transfer required')
    const chosen = new Set(paths)
    if (
      chosen.size !== paths.length ||
      !everyChoiceReviewed(paths, (path) => path, reviewed)
    )
      throw new Error('Invalid collision skip selection')
    return this.lease.withExclusive(reviewed.id, async (held) => {
      const cp = await readStoredCheckpoint(this.storage, reviewed.id)
      if (
        !cp ||
        cp.plan.mechanism !== PlanMechanism.Bytes ||
        reviewedIntent(cp.plan) !== reviewedIntent(reviewed)
      )
        throw new Error('Saved transfer changed since review')
      if (await isFinishedReview(this.storage, cp))
        throw new Error('This review already finished')
      if (
        cp.status !== ExecutionStatus.Ready &&
        cp.status !== ExecutionStatus.Interrupted &&
        cp.status !== ExecutionStatus.NeedsReconciliation &&
        cp.status !== ExecutionStatus.CompletedWithErrors
      )
        throw new Error('Transfer is not available for collision review')
      const plan = cp.plan
      for (const item of plan.items) {
        const wasSkipped =
          item.state === ItemState.Skipped &&
          item.outcome?.kind === OUTCOME.knownNotCommitted &&
          item.outcome.reason === NOT_COMMITTED.collisionSkipped
        const untouched =
          (item.state === ItemState.Pending ||
            (item.state === ItemState.Failed &&
              item.outcome?.kind === OUTCOME.knownNotCommitted &&
              item.outcome.reason === NOT_COMMITTED.freshReviewRequired)) &&
          !item.attemptId &&
          !item.receipt &&
          !item.objectId &&
          !item.acknowledgedObjectIds?.length
        if (chosen.has(item.selection.file.path) && item.selection.conflict)
          throw new Error(
            'Clear the reviewed conflict choice before skipping this file'
          )
        if (chosen.has(item.selection.file.path) && !untouched && !wasSkipped)
          throw new Error(
            'Cannot skip a file with a prior outcome or write attempt'
          )
        if (wasSkipped && !chosen.has(item.selection.file.path)) {
          item.state = ItemState.Pending
          item.outcome = undefined
          item.retryable = undefined
          item.error = undefined
        } else if (chosen.has(item.selection.file.path) && untouched) {
          item.state = ItemState.Skipped
          item.outcome = {
            kind: OUTCOME.knownNotCommitted,
            reason: NOT_COMMITTED.collisionSkipped
          }
          item.retryable = false
          item.error = undefined
        }
      }
      const updatedStatus =
        cp.status === ExecutionStatus.Ready
          ? ExecutionStatus.Ready
          : status(plan)
      await this.#save(plan, updatedStatus, held)
      this.#publish(plan, updatedStatus)
      return structuredClone(plan)
    }) as Promise<ByteTransferPlan>
  }

  /** Save an explicit, destination-issued conditional replacement intent. No write occurs here. */
  async setCollisionReplacements(
    input: ByteTransferPlan,
    writer: FileWriter,
    choices: readonly { path: string; observedId: string }[]
  ): Promise<ByteTransferPlan> {
    if (this.#active) throw new Error('Transfer already in progress')
    const reviewed = parseTransferPlan(input)
    if (reviewed.mechanism !== PlanMechanism.Bytes)
      throw new Error('Byte transfer required')
    const chosen = new Map(
      choices.map(({ path, observedId }) => [path, observedId])
    )
    if (
      chosen.size !== choices.length ||
      choices.some(({ path, observedId }) => !path || !observedId) ||
      !everyChoiceReviewed(choices, (choice) => choice.path, reviewed)
    )
      throw new Error('Invalid collision replacement selection')
    const capability = writer.replacement
    if (!capability || !writer.inspectExisting)
      throw new Error(
        'Conditional replacement unavailable for this destination'
      )
    return this.lease.withExclusive(reviewed.id, async (held) => {
      const cp = await readStoredCheckpoint(this.storage, reviewed.id)
      if (
        !cp ||
        cp.plan.mechanism !== PlanMechanism.Bytes ||
        reviewedIntent(cp.plan) !== reviewedIntent(reviewed)
      )
        throw new Error('Saved transfer changed since review')
      if (await isFinishedReview(this.storage, cp))
        throw new Error('This review already finished')
      if (
        ![
          ExecutionStatus.Ready,
          ExecutionStatus.Interrupted,
          ExecutionStatus.NeedsReconciliation,
          ExecutionStatus.CompletedWithErrors
        ].includes(cp.status ?? '')
      )
        throw new Error('Transfer is not available for collision review')
      const destination = structuredClone(await writer.describe())
      if (
        !validBinding(destination) ||
        !sameBinding(destination, cp.plan.destination)
      )
        throw new Error(
          'The destination account changed. Reconnect and review your files again.'
        )
      const plan = cp.plan
      /* oxlint-disable no-await-in-loop -- the destination is asked about one path at a time, and the write that follows is serial anyway */
      for (const item of plan.items) {
        const path = item.selection.file.path
        if (
          !chosen.has(path) &&
          (item.selection.conflict?.action !== 'replace-if-current' ||
            item.state === ItemState.Completed)
        )
          continue
        if (
          chosen.has(path) &&
          item.selection.conflict &&
          item.selection.conflict.action !== 'replace-if-current'
        )
          throw new Error(
            'Clear the reviewed conflict choice before replacing this file'
          )
        const untouched =
          (item.state === ItemState.Pending ||
            (item.state === ItemState.Failed &&
              item.outcome?.kind === OUTCOME.knownNotCommitted &&
              item.outcome.reason === NOT_COMMITTED.freshReviewRequired)) &&
          !item.attemptId &&
          !item.receipt &&
          !item.objectId &&
          !item.acknowledgedObjectIds?.length
        if (!untouched)
          throw new Error(
            'Cannot change a replacement with a prior outcome or write attempt'
          )
        if (chosen.has(path)) {
          const observedId = chosen.get(path)!
          if (
            item.selection.conflict?.action === 'replace-if-current' &&
            item.state !== ItemState.Failed
          ) {
            if (item.selection.conflict.observedId !== observedId)
              throw new Error(
                `Destination version changed at ${path}. Review it again.`
              )
          } else {
            const target = await capability.observeCurrent(path)
            if (
              !target ||
              target.id !== observedId ||
              typeof target.token !== 'string' ||
              !target.token
            )
              throw new Error(
                `Destination version changed at ${path}. Review it again.`
              )
            item.selection.conflict = {
              action: 'replace-if-current',
              observedId,
              expectedToken: target.token
            }
          }
        } else {
          delete item.selection.conflict
        }
        if (item.state === ItemState.Failed) {
          item.state = ItemState.Pending
          item.outcome = undefined
          item.retryable = undefined
          item.error = undefined
        }
      }
      /* oxlint-enable no-await-in-loop */
      const nextStatus =
        cp.status === ExecutionStatus.Ready
          ? ExecutionStatus.Ready
          : status(plan)
      await this.#attach(cp)
      // Review-phase choices live in the plan record, so it must be rewritten.
      this.#writePlan = true
      held.assertHeld()
      if (held.lost.aborted) throw new Error('Transfer lease lost')
      await this.#persist(plan, nextStatus)
      held.assertHeld()
      if (held.lost.aborted) throw new Error('Transfer lease lost')
      return structuredClone(plan)
    }) as Promise<ByteTransferPlan>
  }

  /** Review removal of only the observed current object after a confirmed new upload. */
  async setCollisionOverwrites(
    input: ByteTransferPlan,
    writer: FileWriter,
    choices: readonly { path: string; observedId: string }[]
  ): Promise<ByteTransferPlan> {
    if (this.#active) throw new Error('Transfer already in progress')
    const reviewed = parseTransferPlan(input)
    if (reviewed.mechanism !== PlanMechanism.Bytes)
      throw new Error('Byte transfer required')
    const chosen = new Map(
      choices.map(({ path, observedId }) => [path, observedId])
    )
    if (
      chosen.size !== choices.length ||
      choices.some(({ path, observedId }) => !path || !observedId) ||
      !everyChoiceReviewed(choices, (choice) => choice.path, reviewed)
    )
      throw new Error('Invalid collision overwrite selection')
    const capability = writer.overwrite
    if (!capability || !writer.inspectExisting)
      throw new Error('Reviewed overwrite unavailable for this destination')
    return this.lease.withExclusive(reviewed.id, async (held) => {
      const cp = await readStoredCheckpoint(this.storage, reviewed.id)
      if (
        !cp ||
        cp.plan.mechanism !== PlanMechanism.Bytes ||
        reviewedIntent(cp.plan) !== reviewedIntent(reviewed)
      )
        throw new Error('Saved transfer changed since review')
      if (await isFinishedReview(this.storage, cp))
        throw new Error('This review already finished')
      if (
        ![
          ExecutionStatus.Ready,
          ExecutionStatus.Interrupted,
          ExecutionStatus.NeedsReconciliation,
          ExecutionStatus.CompletedWithErrors
        ].includes(cp.status ?? '')
      )
        throw new Error('Transfer is not available for collision review')
      const destination = structuredClone(await writer.describe())
      if (
        !validBinding(destination) ||
        !sameBinding(destination, cp.plan.destination)
      )
        throw new Error(
          'The destination account changed. Reconnect and review your files again.'
        )
      const plan = cp.plan
      /* oxlint-disable no-await-in-loop -- the destination is asked about one path at a time, and the write that follows is serial anyway */
      for (const item of plan.items) {
        const path = item.selection.file.path
        if (
          !chosen.has(path) &&
          (item.selection.conflict?.action !== 'overwrite-current' ||
            item.state === ItemState.Completed)
        )
          continue
        if (
          chosen.has(path) &&
          item.selection.conflict &&
          item.selection.conflict.action !== 'overwrite-current'
        )
          throw new Error(
            'Clear the reviewed conflict choice before overwriting this file'
          )
        const untouched =
          (item.state === ItemState.Pending ||
            (item.state === ItemState.Failed &&
              item.outcome?.kind === OUTCOME.knownNotCommitted &&
              item.outcome.reason === NOT_COMMITTED.freshReviewRequired)) &&
          !item.attemptId &&
          !item.receipt &&
          !item.objectId &&
          !item.acknowledgedObjectIds?.length
        if (!untouched)
          throw new Error(
            'Cannot change an overwrite with a prior outcome or write attempt'
          )
        if (chosen.has(path)) {
          const observedId = chosen.get(path)!
          if (
            item.selection.conflict?.action === 'overwrite-current' &&
            item.state !== ItemState.Failed
          ) {
            if (item.selection.conflict.observedId !== observedId)
              throw new Error(
                `The current destination file changed at ${path}. Review it again.`
              )
          } else {
            const current = await capability.observeCurrent(path)
            if (!current || current.id !== observedId)
              throw new Error(
                `The current destination file changed at ${path}. Review it again.`
              )
            item.selection.conflict = {
              action: 'overwrite-current',
              observedId
            }
          }
        } else delete item.selection.conflict
        if (item.state === ItemState.Failed) {
          item.state = ItemState.Pending
          item.outcome = undefined
          item.retryable = undefined
          item.error = undefined
        }
      }
      /* oxlint-enable no-await-in-loop */
      const nextStatus =
        cp.status === ExecutionStatus.Ready
          ? ExecutionStatus.Ready
          : status(plan)
      await this.#attach(cp)
      // Review-phase choices live in the plan record, so it must be rewritten.
      this.#writePlan = true
      held.assertHeld()
      if (held.lost.aborted) throw new Error('Transfer lease lost')
      await this.#persist(plan, nextStatus)
      held.assertHeld()
      if (held.lost.aborted) throw new Error('Transfer lease lost')
      return structuredClone(plan)
    }) as Promise<ByteTransferPlan>
  }

  /** Review a separate version addition. The destination may not display it as current. */
  async setCollisionVersionAdds(
    input: ByteTransferPlan,
    writer: FileWriter,
    choices: readonly { path: string; observedIds: readonly string[] }[]
  ): Promise<ByteTransferPlan> {
    if (this.#active) throw new Error('Transfer already in progress')
    const reviewed = parseTransferPlan(input)
    if (reviewed.mechanism !== PlanMechanism.Bytes)
      throw new Error('Byte transfer required')
    const chosen = new Map(
      choices.map(({ path, observedIds }) => [path, observedIds])
    )
    if (
      chosen.size !== choices.length ||
      choices.some(
        ({ path, observedIds }) =>
          !path ||
          !Array.isArray(observedIds) ||
          !observedIds.length ||
          observedIds.some((id) => typeof id !== 'string' || !id) ||
          new Set(observedIds).size !== observedIds.length
      ) ||
      !everyChoiceReviewed(choices, (choice) => choice.path, reviewed)
    )
      throw new Error('Invalid version addition selection')
    const capability = writer.versions
    const inspect = writer.inspectExisting?.bind(writer)
    if (!capability || !inspect)
      throw new Error('Adding versions unavailable for this destination')
    return this.lease.withExclusive(reviewed.id, async (held) => {
      const cp = await readStoredCheckpoint(this.storage, reviewed.id)
      if (
        !cp ||
        cp.plan.mechanism !== PlanMechanism.Bytes ||
        reviewedIntent(cp.plan) !== reviewedIntent(reviewed)
      )
        throw new Error('Saved transfer changed since review')
      if (await isFinishedReview(this.storage, cp))
        throw new Error('This review already finished')
      if (
        ![
          ExecutionStatus.Ready,
          ExecutionStatus.Interrupted,
          ExecutionStatus.NeedsReconciliation,
          ExecutionStatus.CompletedWithErrors
        ].includes(cp.status ?? '')
      )
        throw new Error('Transfer is not available for collision review')
      const destination = structuredClone(await writer.describe())
      if (
        !validBinding(destination) ||
        !sameBinding(destination, cp.plan.destination)
      )
        throw new Error(
          'The destination account changed. Reconnect and review your files again.'
        )
      const plan = cp.plan
      /* oxlint-disable no-await-in-loop -- the destination is asked about one path at a time, and the write that follows is serial anyway */
      for (const item of plan.items) {
        const path = item.selection.file.path
        if (
          !chosen.has(path) &&
          (item.selection.conflict?.action !== 'add-version' ||
            item.state === ItemState.Completed)
        )
          continue
        if (
          chosen.has(path) &&
          item.selection.conflict &&
          item.selection.conflict.action !== 'add-version'
        )
          throw new Error(
            'Clear the reviewed conflict choice before adding a version'
          )
        const untouched =
          (item.state === ItemState.Pending ||
            (item.state === ItemState.Failed &&
              item.outcome?.kind === OUTCOME.knownNotCommitted &&
              item.outcome.reason === NOT_COMMITTED.freshReviewRequired)) &&
          !item.attemptId &&
          !item.receipt &&
          !item.objectId &&
          !item.acknowledgedObjectIds?.length
        if (!untouched)
          throw new Error(
            'Cannot change a version addition with a prior outcome or write attempt'
          )
        if (chosen.has(path)) {
          const reviewedIds = [...chosen.get(path)!].sort(compareText)
          if (
            item.selection.conflict?.action === 'add-version' &&
            item.state !== ItemState.Failed
          ) {
            if (
              !sameVersionIds(item.selection.conflict.observedIds, reviewedIds)
            )
              throw new Error(
                `Destination versions changed at ${path}. Review them again.`
              )
          } else {
            const current = observedVersionIds(await inspect([path]), path)
            if (!sameVersionIds(current, reviewedIds))
              throw new Error(
                `Destination versions changed at ${path}. Review them again.`
              )
            item.selection.conflict = {
              action: 'add-version',
              observedIds: reviewedIds
            }
          }
        } else {
          delete item.selection.conflict
        }
        if (item.state === ItemState.Failed) {
          item.state = ItemState.Pending
          item.outcome = undefined
          item.retryable = undefined
          item.error = undefined
        }
      }
      /* oxlint-enable no-await-in-loop */
      const nextStatus =
        cp.status === ExecutionStatus.Ready
          ? ExecutionStatus.Ready
          : status(plan)
      await this.#attach(cp)
      // Review-phase choices live in the plan record, so it must be rewritten.
      this.#writePlan = true
      held.assertHeld()
      if (held.lost.aborted) throw new Error('Transfer lease lost')
      await this.#persist(plan, nextStatus)
      held.assertHeld()
      if (held.lost.aborted) throw new Error('Transfer lease lost')
      return structuredClone(plan)
    }) as Promise<ByteTransferPlan>
  }

  /**
   * A job reports its own work.
   *
   * The block a previous transfer could not confirm, the bars it was sending and the
   * timings it took belong to that transfer: shown against the next one, they name
   * files it never touched.
   */
  #beginJob() {
    this.#progressJob = undefined
    this.#frozenItems.clear()
    this.#blockFailure = undefined
    this.#clearSending()
    this.#timings.clear()
    this.#itemStart.clear()
    this.#readDone.clear()
  }
  async #create(input: TransferPlan): Promise<TransferPlan> {
    // Before the review is prepared, so its first snapshot does not carry the last
    // transfer's block. A transfer still running owns the state this would clear.
    if (!this.#active) this.#beginJob()
    const plan = parseTransferPlan(input)
    // A new intent holds files nothing has touched. The exception is the engine's own
    // verdict on a file the source would not open: that is a fact about the selection,
    // not a decision the person made, so it needs no re-review — and keeping it in the
    // plan is what makes the plan the whole selection.
    if (
      plan.items.some(
        (item) =>
          !isSourceReadFailure(item) &&
          (item.state !== ItemState.Pending || item.retryCount !== 0)
      )
    )
      throw new Error('New reviewed intent requires untouched pending entries')
    await this.lease.withExclusive(plan.id, async (held) => {
      if (await this.storage.hasItem(`transfer:${plan.id}`))
        throw new Error('Reviewed transfer already exists')
      await this.#save(plan, ExecutionStatus.Ready, held)
    })
    return structuredClone(plan)
  }
  async prepareBytes(
    reader: Pick<FileReader, 'describe' | 'measureFile'>,
    writer: Pick<FileWriter, 'describe'>,
    files: readonly FileResource[],
    root = 'root',
    project?: (
      file: FileResource,
      preparedAt: number
    ) => Promise<PlannedFileMetadata>,
    signal?: AbortSignal,
    // The id the record is stored under. A caller that must find the record again by a
    // name it already knows supplies it; everything else lets the job name itself.
    id = `job_${crypto.randomUUID()}`
  ): Promise<ByteTransferPlan> {
    if (
      typeof reader.describe !== 'function' ||
      typeof writer.describe !== 'function'
    )
      throw new Error('Authenticated endpoint binding unavailable')
    const selected = await measureConversions(reader, files, signal)
    assertReviewedFiles([...selected])
    const source = structuredClone(await reader.describe(root))
    const observed = this.#reviewDescriptions.then(async () =>
      structuredClone(await writer.describe())
    )
    this.#reviewDescriptions = observed.then(
      () => {},
      () => {}
    )
    const destination = await observed
    if (!validBinding(source) || !validBinding(destination))
      throw new Error('Authenticated endpoint binding is incomplete')
    const now = Date.now()
    const settled = new Uint8Array(selected.length)
    const items: FileTransferItem[] = await mapBounded(
      selected.map((file, index) => ({ file, index })),
      INSPECTION_READS,
      async ({ file, index }) => {
        const item = (): FileTransferItem => ({
          id: crypto.randomUUID(),
          selection: { kind: SelectionKind.File as const, file },
          state: ItemState.Pending,
          retryCount: 0
        })
        if (!project) return item()
        try {
          settled[index] = READ
          const pending = item()
          const output = await project(file, now)
          return { ...pending, selection: { ...pending.selection, output } }
        } catch (cause) {
          settled[index] = REFUSED
          // A cancelled review is not a review of unreadable files: the person moved
          // on, so the failure travels and no plan is written for a selection nobody
          // is looking at.
          if (signal?.aborted) throw signal.reason ?? cause
          // A run of refusals this long is the source not answering, not a folder of
          // files it will not open. The run is counted by position in the selection,
          // not by arrival: refusals finish out of order, and a review that is reading
          // every other file is still reading. A sign-in that lapses part-way through
          // is the case this exists for — asking it thousands more times would save
          // the rest of the review as files nothing can copy.
          if (refusalRun(settled, index) >= REFUSAL_RUN)
            throw new Error(
              `The source could not read ${REFUSAL_RUN} files in a row, so this review stopped`,
              { cause }
            )
          // One file the source will not open is one file the copy cannot make, and it
          // stays an item: the plan is the selection, so the counts, the start check,
          // the finish question and the saved-import list all read one list. The record
          // requires a reason, so a source that threw nothing readable still gets one.
          const refusedItem: FileTransferItem = {
            ...item(),
            state: ItemState.Skipped,
            outcome: {
              kind: OUTCOME.knownNotCommitted,
              reason: NOT_COMMITTED.sourceReadFailed
            },
            error: messageOf(cause) || 'The source would not read this file'
          }
          return refusedItem
        }
      }
    )
    // The last read can finish while the review is being assembled, and an abort in
    // that window still supersedes it: a saved plan here is an import for a review
    // nobody is looking at. This is the last moment the check can refuse without side
    // effects — once `#create` runs, the plan is durable, and a review that is
    // superseded after that is the caller's to drop rather than the file's to unwrite.
    if (signal?.aborted)
      throw signal.reason ?? new Error('Preparation cancelled')
    return (await this.#create({
      id,
      source,
      destination,
      mechanism: PlanMechanism.Bytes,
      placement: Placement.PreservePath,
      items,
      // What a run will send. A file the source would not read is in the selection but
      // not in the bytes, so a total that counted it would promise progress it cannot
      // make.
      totalSize: items.reduce(
        (n, item) => (isSourceReadFailure(item) ? n : n + fileOf(item).size),
        0
      ),
      itemCount: items.length,
      createdAt: now,
      updatedAt: now
    })) as ByteTransferPlan
  }
  async prepareReference(
    client: ReferenceCopyClient,
    selections: {
      objectId: string
      policy: {
        conflict: ReferencePolicy['conflict']
        metadata?: ReferencePolicy['metadata']
      }
    }[]
  ): Promise<ReferenceTransferPlan> {
    const selected = structuredClone(selections)
    const bindings = structuredClone(await client.describe())
    const items: ObjectTransferItem[] = []
    /* oxlint-disable no-await-in-loop -- resume verification asks about one object at a time, in the order the review recorded them */
    for (const chosen of selected) {
      const object = structuredClone(await client.inspect(chosen.objectId))
      if (object.objectId !== chosen.objectId)
        throw new Error('Resolved reference does not match source selector')
      items.push({
        id: crypto.randomUUID(),
        selection: {
          kind: SelectionKind.Object,
          object,
          policy: {
            conflict: chosen.policy.conflict,
            metadata: chosen.policy.metadata ?? { kind: 'preserve' }
          }
        },
        state: ItemState.Pending,
        retryCount: 0
      })
    }
    /* oxlint-enable no-await-in-loop */
    const now = Date.now()
    return (await this.#create({
      id: `job_${crypto.randomUUID()}`,
      ...bindings,
      mechanism: PlanMechanism.Reference,
      items,
      itemCount: items.length,
      totalSize: items.reduce((n, i) => n + i.selection.object.size, 0),
      createdAt: now,
      updatedAt: now
    })) as ReferenceTransferPlan
  }
  async #verify(plan: TransferPlan, reader: FileReader, writer: FileWriter) {
    const source = structuredClone(await reader.describe(plan.source.root))
    const destination = structuredClone(await writer.describe())
    if (
      !validBinding(source) ||
      !validBinding(destination) ||
      !sameBinding(source, plan.source) ||
      !sameBinding(destination, plan.destination)
    )
      throw new Error(
        'The source or destination changed. Reconnect and review your files again.'
      )
  }
  async #inspect(
    plan: TransferPlan,
    item: TransferItem,
    reader: FileReader,
    writer: FileWriter
  ) {
    const f = fileOf(item)
    if (
      item.selection.kind === SelectionKind.File &&
      !item.selection.output &&
      (!f.mimeType || !Number.isFinite(f.modifiedTime) || !f.modifiedTime)
    )
      throw new Error(
        'Saved file details are incomplete. Review them again before importing.'
      )
    const c = await reader.getMetadata(
      f.id,
      f.path.slice(1, f.path.lastIndexOf('/')),
      plan.source.root
    )
    if (
      c.id !== f.id ||
      c.name !== f.name ||
      c.parentId !== f.parentId ||
      c.path !== f.path ||
      // A converted file has no stored length to re-read, so its measured size cannot
      // show that this is still the same document; its revision does. Every stored
      // file keeps the exact-length check.
      (!f.converted && c.size !== f.size) ||
      c.converted?.from !== f.converted?.from ||
      c.modifiedTime !== f.modifiedTime ||
      c.mimeType !== f.mimeType ||
      (f.hash !== undefined && f.hash !== c.hash) ||
      (f.revision !== undefined && f.revision !== c.revision) ||
      (f.checksums &&
        !f.checksums.every((a) =>
          c.checksums?.some(
            (b) =>
              a.algorithm === b.algorithm &&
              a.value === b.value &&
              a.encoding === b.encoding
          )
        ))
    )
      throw new Error('Source file changed since checkpoint')
    const conflict =
      item.selection.kind === SelectionKind.File
        ? item.selection.conflict
        : undefined
    if (conflict?.action === 'replace-if-current') {
      if (!writer.replacement || !writer.inspectExisting)
        throw new Error(
          'Conditional replacement unavailable for this destination'
        )
      const current = await writer.replacement.observeCurrent(f.path)
      if (
        !current ||
        current.id !== conflict.observedId ||
        current.token !== conflict.expectedToken
      )
        throw new Error(
          `Destination version changed at ${f.path}. Review it again before importing.`
        )
    } else if (conflict?.action === 'overwrite-current') {
      if (!writer.overwrite || !writer.inspectExisting)
        throw new Error('Reviewed overwrite unavailable for this destination')
      const current = await writer.overwrite.observeCurrent(f.path)
      if (!current || current.id !== conflict.observedId)
        throw new Error(
          `The current destination file changed at ${f.path}. Review it again before importing.`
        )
    } else if (conflict?.action === 'add-version') {
      if (!writer.versions || !writer.inspectExisting)
        throw new Error('Adding versions unavailable for this destination')
      const current = observedVersionIds(
        await writer.inspectExisting([f.path]),
        f.path
      )
      if (!sameVersionIds(current, conflict.observedIds))
        throw new Error(
          `Destination versions changed at ${f.path}. Review them again before importing.`
        )
    } else if (writer.inspectExisting) {
      const observed = await writer.inspectExisting([f.path])
      if (
        !Array.isArray(observed) ||
        observed.some((entry) => entry.path !== f.path)
      )
        throw new Error(
          'Destination inventory returned an invalid file observation'
        )
      if (observed.length)
        throw new Error(
          `A file already exists in the destination at ${f.path}. Review it before importing.`
        )
    }
  }
  async executeBytes(
    input: TransferPlan,
    reader: FileReader,
    writer: FileWriter
  ): Promise<TransferItemResult[]> {
    if (input.mechanism !== PlanMechanism.Bytes)
      throw new Error('Explicit byte mechanism required')
    return this.#execute(input, {
      mechanism: PlanMechanism.Bytes,
      verify: (plan) => this.#verify(plan, reader, writer),
      inspect: (plan, item) => this.#inspect(plan, item, reader, writer),
      read: async (item) => {
        const file = fileOf(item)
        const measurement = {
          trace: file.id,
          labels: {
            adapter: input.source.adapter,
            ...(hostOf(input.source.deployment) === undefined
              ? {}
              : { host: hostOf(input.source.deployment)! }),
            // One for an attempt the file needed again, so a stage total is the
            // sum of what each span cost rather than a sum of running totals.
            ...(item.retryCount > 0 ? { retries: 1 } : {})
          }
        }
        return measureRead(this.#meter() ?? noMeter, measurement, () =>
          reader.readFile(file.id, undefined, undefined, readExpectation(file))
        )
      },
      transfer: async (plan, item, stream, recordUploaded) => {
        const f = fileOf(item)
        const proposed =
          item.selection.kind === SelectionKind.File
            ? item.selection.output
            : undefined
        const type = proposed?.type ?? f.mimeType
        const time = proposed?.updatedAt ?? f.modifiedTime
        if (!type || !time)
          throw new Error('Reviewed file metadata is incomplete')
        const metadata = {
          name: f.name,
          type,
          size: f.size,
          directory: f.path.slice(0, f.path.lastIndexOf('/')),
          createdAt: proposed?.createdAt ?? time,
          updatedAt: time
        }
        const conflict =
          item.selection.kind === SelectionKind.File
            ? item.selection.conflict
            : undefined
        if (conflict?.action === 'replace-if-current') {
          if (!writer.replacement)
            throw new Error(
              'Conditional replacement unavailable for this destination'
            )
          return writer.replacement.replaceIfCurrent(
            f.path,
            conflict.expectedToken,
            stream!,
            metadata
          )
        }
        if (conflict?.action === 'overwrite-current') {
          if (!writer.overwrite || !recordUploaded)
            throw new Error(
              'Reviewed overwrite unavailable for this destination'
            )
          return writer.overwrite.uploadThenRemoveCurrent(
            f.path,
            conflict.observedId,
            stream!,
            metadata,
            recordUploaded
          )
        }
        if (conflict?.action === 'add-version') {
          if (!writer.versions)
            throw new Error('Adding versions unavailable for this destination')
          return writer.versions.addVersion(f.path, stream!, metadata)
        }
        const key = `item:${item.id}`
        const observing = this.#sendingReporter(plan, key, [item.id])
        try {
          return observing
            ? await writer.writeFile(f.path, stream!, metadata, observing)
            : await writer.writeFile(f.path, stream!, metadata)
        } finally {
          // This value belongs to the commit that was in flight, not to the next one.
          this.#clearSending(key)
        }
      },
      ...(writer.writeGroup && this.#grouping
        ? {
            // A replacement can share the block: the delete waits until the copy
            // it belongs to is confirmed, so a failed block deletes nothing.
            ...(writer.overwrite?.stageReplacement &&
            writer.overwrite?.removeReplaced
              ? {
                  stageGroupedReplacement: async (item: TransferItem) => {
                    if (
                      item.selection.kind !== SelectionKind.File ||
                      item.selection.conflict?.action !== 'overwrite-current'
                    )
                      throw new Error(
                        'Only a reviewed replacement can be staged'
                      )
                    const f = fileOf(item)
                    const proposed = item.selection.output
                    const type = proposed?.type ?? f.mimeType
                    const time = proposed?.updatedAt ?? f.modifiedTime
                    if (!type || !time)
                      throw new Error('Reviewed file metadata is incomplete')
                    return writer.overwrite!.stageReplacement!(
                      f.path,
                      item.selection.conflict.observedId,
                      {
                        name: f.name,
                        type,
                        size: f.size,
                        directory: f.path.slice(0, f.path.lastIndexOf('/')),
                        createdAt: proposed?.createdAt ?? time,
                        updatedAt: time
                      }
                    )
                  },
                  finishGroupedReplacement: async (
                    item: TransferItem,
                    objectId: string
                  ) => {
                    if (
                      item.selection.kind !== SelectionKind.File ||
                      item.selection.conflict?.action !== 'overwrite-current'
                    )
                      throw new Error(
                        'Only a reviewed replacement can be finished'
                      )
                    return writer.overwrite!.removeReplaced!(
                      fileOf(item).path,
                      item.selection.conflict.observedId,
                      objectId
                    )
                  }
                }
              : {}),
            transferGroup: async (
              plan: TransferPlan,
              items: readonly TransferItem[],
              open: (item: TransferItem) => Promise<ReadableStream<Uint8Array>>,
              staged: ReadonlyMap<string, FileMetadata>
            ) => {
              const writable: GroupedWrite[] = items.map((item) => {
                const f = fileOf(item)
                const proposed =
                  item.selection.kind === SelectionKind.File
                    ? item.selection.output
                    : undefined
                const type = proposed?.type ?? f.mimeType
                const time = proposed?.updatedAt ?? f.modifiedTime
                if (!type || !time)
                  throw new Error('Reviewed file metadata is incomplete')
                return {
                  id: item.id,
                  path: f.path,
                  size: f.size,
                  // The file's own trace, so the packer's spans for this copy join
                  // the read that fetched it.
                  trace: f.id,
                  // A replacement's copy uses the timestamp its staging step chose,
                  // so the new version sorts after the one it replaces.
                  metadata: staged.get(item.id) ?? {
                    name: f.name,
                    type,
                    size: f.size,
                    directory: f.path.slice(0, f.path.lastIndexOf('/')),
                    createdAt: proposed?.createdAt ?? time,
                    updatedAt: time
                  },
                  open: () => open(item)
                }
              })
              const memberIds = writable.map((write) => write.id)
              const key = memberIds.join(',')
              const observing = this.#sendingReporter(plan, key, memberIds)
              let outcomes: readonly GroupedWriteOutcome[]
              try {
                outcomes = observing
                  ? await writer.writeGroup!(writable, observing)
                  : await writer.writeGroup!(writable)
              } finally {
                // This observation belongs to the commit that was in flight.
                this.#clearSending(key)
              }
              if (outcomes.length !== writable.length)
                throw new Error(
                  'The destination returned an incomplete group result.'
                )
              return outcomes.map((settled) => settled.result)
            }
          }
        : {})
    })
  }
  async executeReference(
    input: TransferPlan,
    client: ReferenceCopyClient
  ): Promise<TransferItemResult[]> {
    if (input.mechanism !== PlanMechanism.Reference)
      throw new Error('Explicit reference mechanism required')
    return this.#execute(input, {
      mechanism: PlanMechanism.Reference,
      verify: async (plan) => {
        const current = structuredClone(await client.describe())
        if (
          !validBinding(current.source) ||
          !validBinding(current.destination) ||
          !sameBinding(current.source, plan.source) ||
          !sameBinding(current.destination, plan.destination)
        )
          throw new Error('Reference endpoint binding changed')
      },
      inspect: async (_plan, item) => {
        const saved = objectOf(item).object
        const current = await client.inspect(saved.objectId)
        if (
          current.objectId !== saved.objectId ||
          current.size !== saved.size ||
          JSON.stringify(current.metadata) !== JSON.stringify(saved.metadata)
        )
          throw new Error('Reference source changed since review')
      },
      transfer: async (plan, item) => {
        const selection = objectOf(item)
        const result = await client.copy(
          structuredClone({
            source: plan.source,
            destination: plan.destination
          }),
          structuredClone(selection.object),
          structuredClone(selection.policy)
        )
        return result.success
          ? { success: true, path: item.id, objectId: result.objectId }
          : {
              success: false,
              path: item.id,
              ...(result.observedObjectId === undefined
                ? {}
                : { objectId: result.observedObjectId }),
              acknowledgedObjectIds: result.acknowledgedObjectIds,
              effect: result.effect,
              error: result.error,
              retryable: false
            }
      }
    })
  }
  async #execute(
    input: TransferPlan,
    operation: Operation
  ): Promise<TransferItemResult[]> {
    if (this.#active) throw new Error('Transfer already in progress')
    const reviewed = parseTransferPlan(input)
    if (reviewed.mechanism !== operation.mechanism)
      throw new Error('Execution route mismatch')
    const key = reviewedIntent(reviewed)
    this.#active = true
    this.#paused = false
    this.#stopped = false
    // A rate is a fact about the run that is running, so it starts here and leaves
    // with the run rather than outliving it into the next one.
    this.#runStartedAt = this.#clock()
    this.#committedAtStart = reviewed.items
      .filter((item) => outcome(item) === OUTCOME.committed)
      .reduce((total, item) => total + resourceSize(item), 0)
    this.#beginJob()
    this.#progressJob = reviewed.id
    let executionPlan: TransferPlan | undefined
    try {
      return await this.lease.withExclusive(reviewed.id, async (held) => {
        const cp = await readStoredCheckpoint(this.storage, reviewed.id)
        if (!cp)
          throw new Error(
            'No saved import was found. Check your Sia app before trying again.'
          )
        if (await isFinishedReview(this.storage, cp))
          throw new Error('This review already finished')
        if (reviewedIntent(cp.plan) !== key)
          throw new Error(
            'Saved transfer changed since review. Select Resume again.'
          )
        this.#runIntent = { id: reviewed.id, intent: key }
        if (
          // The record holds one lifecycle value, and a completed status matches every
          // item being committed, so the status answers the question.
          cp.status === ExecutionStatus.Completed ||
          (cp.plan.items.length > 0 &&
            cp.plan.items.every((i) => outcome(i) === OUTCOME.committed))
        )
          throw new Error(
            'This saved transfer is no longer available to resume: completed'
          )
        const plan = cp.plan
        executionPlan = plan
        await operation.verify(plan)
        held.assertHeld()
        for (const item of plan.items) {
          if (outcome(item) === OUTCOME.unknown) {
            item.outcome = { kind: OUTCOME.unknown }
            item.state = ItemState.Failed
            item.retryable = false
            item.error ??=
              'Interrupted or uncertain write requires reconciliation before another upload'
          }
        }
        await this.#save(plan, ExecutionStatus.Running, held)
        this.#publish(plan, ExecutionStatus.Running)
        const results: TransferItemResult[] = []
        await this.#runPool(plan, operation, held, this.#concurrency, results)
        const terminal = status(plan, this.#stopped)
        try {
          await this.#save(plan, terminal, held)
        } catch (error) {
          const failure = new Error(
            `Final status persistence failed: ${messageOf(error)}`,
            { cause: error }
          )
          // The items say the import finished; the record that would let a reload
          // agree does not. Whoever reads the report needs both halves.
          log.error(
            'a finished import could not be recorded as finished: {message}',
            {
              plan: plan.id,
              message: failure.message
            }
          )
          this.#publish(
            plan,
            ExecutionStatus.Interrupted,
            false,
            failure.message
          )
          throw failure
        }
        this.#publish(plan, terminal, true, undefined, this.#blockFailure)
        const committed = plan.items.filter(
          (item) => outcome(item) === OUTCOME.committed
        ).length
        // "Ended", not "finished": a halted run reports its counts too, and the
        // warning above says which file made it stop.
        log.info(
          'the import ended: {committed} of {total} files committed, {failed} failed, {skipped} skipped',
          {
            plan: plan.id,
            status: terminal,
            committed,
            failed: plan.items.filter((item) => item.state === ItemState.Failed)
              .length,
            skipped: plan.items.filter(
              (item) => item.state === ItemState.Skipped
            ).length,
            total: plan.items.length
          }
        )
        return structuredClone(results)
      })
    } catch (error) {
      if (
        executionPlan &&
        !(this.#snapshot?.plan.id === reviewed.id && !this.#snapshot.durable)
      )
        this.#publish(
          executionPlan,
          executionPlan.items.some((i) => outcome(i) === OUTCOME.unknown)
            ? ExecutionStatus.NeedsReconciliation
            : ExecutionStatus.Interrupted,
          false,
          messageOf(error)
        )
      throw error
    } finally {
      this.#readBytes.clear()
      this.#runStartedAt = undefined
      this.#committedAtStart = 0
      this.#active = false
    }
  }
  /** Re-reads both bindings periodically, then this one destination path. */
  async #recheck(
    plan: TransferPlan,
    item: TransferItem,
    operation: Operation,
    forceVerify: boolean
  ): Promise<void> {
    if (
      forceVerify ||
      this.#itemsSinceVerify >= 25 ||
      Date.now() - this.#lastVerifyAt >= 15_000
    ) {
      await operation.verify(plan)
      this.#lastVerifyAt = Date.now()
      this.#itemsSinceVerify = 0
    } else this.#itemsSinceVerify++
    await operation.inspect(plan, item)
  }
  /** A destination observation changed: nothing was written, and review is needed. */
  async #reviewRequired(
    plan: TransferPlan,
    item: TransferItem,
    error: unknown,
    held: HeldJobLease
  ): Promise<void> {
    item.state = ItemState.Failed
    item.error = messageOf(error)
    item.retryable = false
    item.outcome = {
      kind: OUTCOME.knownNotCommitted,
      reason: NOT_COMMITTED.freshReviewRequired
    }
    // Nothing was written and the run halts here, so this line is the only
    // account of why 40 files went through and the 41st stopped everything.
    log.warning('the run stopped at {path}: {message}', {
      plan: plan.id,
      path:
        item.selection.kind === SelectionKind.File
          ? item.selection.file.path
          : item.id,
      reason: NOT_COMMITTED.freshReviewRequired,
      retryable: item.retryable,
      message: item.error
    })
    await this.#save(plan, ExecutionStatus.Running, held)
    this.#publish(plan, ExecutionStatus.Running)
  }
  /**
   * Stops dispatching because a commit may have landed.
   *
   * The files after it are never attempted, so this line is the only account of
   * why the run ended short: an uncertain commit is not something a person can
   * reconstruct afterwards, and the row they see is one of many.
   */
  #haltOnUncertain(plan: TransferPlan, items: readonly TransferItem[]): true {
    const first = items[0]
    log.warning('the run halted on an uncertain block at {path}: {message}', {
      plan: plan.id,
      path:
        first?.selection.kind === SelectionKind.File
          ? first.selection.file.path
          : first?.id,
      files: items.length,
      message: first?.error ?? 'the destination did not answer'
    })
    return true
  }
  /** Applies one destination result to its item, exactly as a single write does. */
  #recordTimings(item: TransferItem, reported?: ItemTimings): void {
    const start = this.#itemStart.get(item.id)
    const readDone = this.#readDone.get(item.id)
    if (start !== undefined) {
      const timings: ItemTimings = { ...reported }
      if (readDone !== undefined)
        timings.readMs = Math.max(0, Math.round(readDone - start))
      timings.totalMs = Math.max(0, Math.round(this.#clock() - start))
      this.#timings.set(item.id, timings)
    }
    this.#itemStart.delete(item.id)
    this.#readDone.delete(item.id)
  }
  #settle(plan: TransferPlan, item: TransferItem, result: WriteResult): void {
    this.#recordTimings(item, result.timings)
    item.acknowledgedObjectIds = result.acknowledgedObjectIds?.slice()
    if (result.objectId) item.objectId = result.objectId
    this.#readBytes.delete(item.id)
    if (result.success) {
      if (
        result.receipt &&
        result.objectId &&
        item.selection.kind === SelectionKind.File &&
        item.selection.output
      )
        item.receipt = structuredClone(result.receipt)
      item.state = ItemState.Completed
      item.outcome = { kind: OUTCOME.committed }
      item.retryable = false
      return
    }
    const known =
      result.effect === 'not-committed' &&
      !result.objectId &&
      !result.acknowledgedObjectIds?.length
    item.state = ItemState.Failed
    item.error = result.error ?? 'Unknown write error'
    item.outcome = known
      ? {
          kind: OUTCOME.knownNotCommitted,
          reason: NOT_COMMITTED.destinationRejected
        }
      : { kind: OUTCOME.unknown }
    item.retryable =
      known &&
      result.retryable === true &&
      !(item.selection.kind === SelectionKind.File && item.selection.conflict)
    void plan
  }
  /**
   * Several plain copies in one destination commit.
   *
   * Every item still gets its own durable intent before the commit, its own
   * outcome after it, and its own retry if the destination refused it without
   * committing. What the group changes is the blast radius: a commit that fails
   * without a per-object contract leaves every item in it uncertain, so the size of a
   * group is a safety decision.
   */
  /**
   * A failed commit is one event.
   *
   * Sia packs the whole commit into shared slabs, so a commit that never sealed says
   * nothing about which of its files arrived. The block and its size is the answer;
   * forty rows saying "may have arrived" repeat it.
   */
  #blockWarning(count: number, detail: string): string {
    const files = `${count} ${count === 1 ? 'file' : 'files'}`
    return `${files} were sent as one block, so Sia cannot confirm them one by one. ${detail} Check ${count === 1 ? 'it' : 'them'} in your Sia app before another attempt.`
  }
  async #runGroup(
    plan: TransferPlan,
    items: readonly TransferItem[],
    operation: Operation,
    held: HeldJobLease
  ): Promise<{
    results: TransferItemResult[]
    retry: TransferItem[]
    halt: boolean
  }> {
    const open = operation.read?.bind(operation)
    const transferGroup = operation.transferGroup
    if (!open || !transferGroup)
      throw new Error('Grouped destination operation is incomplete')
    const results: TransferItemResult[] = []
    const retry: TransferItem[] = []
    const prepared: TransferItem[] = []
    const stagedMetadata = new Map<string, FileMetadata>()
    /**
     * Ends the group before its commit.
     *
     * A prepared member was marked in progress and never read, so it is known not to
     * have been committed. Left in progress it would ask the person to reconcile data
     * nothing touched, and the import could not resume.
     */
    const abandon = async () => {
      for (const item of prepared) {
        item.state = ItemState.Failed
        item.outcome = {
          kind: OUTCOME.knownNotCommitted,
          reason: NOT_COMMITTED.interrupted
        }
        item.error = 'The import stopped before this file was read.'
        item.retryable = !this.#stopped
        this.#readBytes.delete(item.id)
        this.#itemStart.delete(item.id)
        this.#readDone.delete(item.id)
        results.push({
          item: structuredClone(item),
          success: false,
          error: item.error,
          objectId: item.objectId
        })
      }
      prepared.length = 0
      await this.#save(plan, ExecutionStatus.Running, held)
      this.#publish(plan, ExecutionStatus.Running)
      return { results, retry: [], halt: true }
    }
    /* oxlint-disable no-await-in-loop -- a staged replacement is a sequence: each step's last write is the next step's precondition */
    for (const item of items) {
      if (!(await this.#wait(plan, held))) return abandon()
      held.assertHeld()
      if (held.lost.aborted) throw new Error('Transfer lease lost')
      if (this.#stopped) return abandon()
      try {
        await this.#recheck(plan, item, operation, false)
      } catch (error) {
        await this.#reviewRequired(plan, item, error, held)
        return {
          results: [
            ...results,
            { item: structuredClone(item), success: false, error: item.error }
          ],
          retry,
          halt: true
        }
      }
      // A replacement's first half runs before anything is sent: it verifies the
      // reviewed object is still current and chooses the copy's timestamp. A
      // refusal here is that file's own answer, not the block's.
      if (
        item.selection.kind === SelectionKind.File &&
        item.selection.conflict?.action === 'overwrite-current' &&
        operation.stageGroupedReplacement
      ) {
        const staged = await operation.stageGroupedReplacement(item)
        if ('refused' in staged) {
          item.state = ItemState.Failed
          item.error = staged.refused
          item.outcome = {
            kind: OUTCOME.knownNotCommitted,
            reason: NOT_COMMITTED.freshReviewRequired
          }
          item.retryable = false
          results.push({
            item: structuredClone(item),
            success: false,
            error: item.error
          })
          await this.#save(plan, ExecutionStatus.Running, held)
          this.#publish(plan, ExecutionStatus.Running)
          // One file's destination changed; the rest of the block did not.
          continue
        }
        stagedMetadata.set(item.id, staged.metadata)
      }
      item.state = ItemState.InProgress
      item.outcome = undefined
      item.error = undefined
      item.attemptId = crypto.randomUUID()
      item.retryCount = 0
      this.#itemStart.set(item.id, this.#clock())
      await this.#save(plan, ExecutionStatus.Running, held)
      this.#publish(plan, ExecutionStatus.Running)
      prepared.push(item)
    }
    /* oxlint-enable no-await-in-loop */
    if (!prepared.length) return { results, retry, halt: false }
    if (!(await this.#wait(plan, held))) return abandon()
    held.assertHeld()
    let outcomes: readonly WriteResult[] | undefined
    this.#blockFailure = undefined
    try {
      outcomes = await transferGroup(
        plan,
        prepared,
        async (item) => {
          const stream = await open(item)
          const size = resourceSize(item)
          this.#readBytes.set(item.id, 0)
          this.#lastReadPublish = 0
          return observeRead(stream, (chunkSize) => {
            const read = (this.#readBytes.get(item.id) ?? 0) + chunkSize
            this.#readBytes.set(item.id, read)
            const now = Date.now()
            if (read >= size && !this.#readDone.has(item.id))
              this.#readDone.set(item.id, this.#clock())
            if (now - this.#lastReadPublish >= 100 || read >= size) {
              this.#lastReadPublish = now
              this.#publish(plan, ExecutionStatus.Running)
            }
          })
        },
        stagedMetadata
      )
    } catch (error) {
      // The commit may have happened for any of them; nothing here can tell.
      for (const item of prepared) {
        item.state = ItemState.Failed
        item.error = messageOf(error)
        item.outcome = { kind: OUTCOME.unknown }
        item.retryable = false
        this.#readBytes.delete(item.id)
        results.push({
          item: structuredClone(item),
          success: false,
          error: item.error,
          objectId: item.objectId
        })
      }
      await this.#save(plan, ExecutionStatus.Running, held)
      this.#publish(
        plan,
        ExecutionStatus.NeedsReconciliation,
        false,
        this.#blockWarning(prepared.length, messageOf(error)),
        { count: prepared.length, itemIds: prepared.map((item) => item.id) }
      )
      this.#haltOnUncertain(plan, prepared)
      return { results, retry, halt: true }
    }
    if (outcomes.length !== prepared.length) {
      for (const item of prepared) {
        item.state = ItemState.Failed
        item.error = 'The destination returned an incomplete group result.'
        item.outcome = { kind: OUTCOME.unknown }
        item.retryable = false
        results.push({
          item: structuredClone(item),
          success: false,
          error: item.error,
          objectId: item.objectId
        })
      }
      await this.#save(plan, ExecutionStatus.Running, held)
      this.#publish(
        plan,
        ExecutionStatus.NeedsReconciliation,
        false,
        this.#blockWarning(
          prepared.length,
          'The destination returned an incomplete result for the block.'
        ),
        { count: prepared.length, itemIds: prepared.map((item) => item.id) }
      )
      this.#haltOnUncertain(plan, prepared)
      return { results, retry, halt: true }
    }
    let halt = false
    prepared.forEach((item, index) =>
      this.#settle(plan, item, outcomes![index]!)
    )
    // The upload is confirmed; only now may the replaced copy go. If this fails, the
    // new copy stays and the old one is still there: an extra version the person can
    // still reach.
    if (operation.finishGroupedReplacement) {
      /* oxlint-disable no-await-in-loop -- finishing a grouped replacement is one round-trip per file, and the receipt is built from each answer */
      for (const item of prepared) {
        if (item.state !== ItemState.Completed || !item.objectId) continue
        if (
          item.selection.kind !== SelectionKind.File ||
          item.selection.conflict?.action !== 'overwrite-current'
        )
          continue
        const removed = await operation.finishGroupedReplacement(
          item,
          item.objectId
        )
        if ('error' in removed)
          item.error = `The copy is saved, but the one it replaces is still there: ${removed.error}`
      }
      /* oxlint-enable no-await-in-loop */
    }
    try {
      await this.#save(plan, ExecutionStatus.Running, held)
    } catch (error) {
      for (const item of prepared) {
        item.state = ItemState.Failed
        item.outcome = { kind: OUTCOME.unknown }
        item.retryable = false
      }
      const failure = new Error(
        `Couldn’t save the upload result: ${messageOf(error)}. The outcome is unknown. Check your Sia app before another upload.`,
        { cause: error }
      )
      this.#publish(
        plan,
        ExecutionStatus.NeedsReconciliation,
        false,
        failure.message
      )
      throw failure
    }
    this.#publish(plan, ExecutionStatus.Running)
    for (const item of prepared) {
      if (item.outcome?.kind === OUTCOME.unknown) halt = true
      // A destination refusal that committed nothing is safe to retry alone.
      if (item.retryable && !halt) retry.push(item)
      results.push({
        item: structuredClone(item),
        success: item.outcome?.kind === OUTCOME.committed,
        error: item.error,
        objectId: item.objectId
      })
    }
    return { results, retry, halt }
  }
  /** One reviewed item, start to durable outcome. Serial and pooled runs share it. */
  async #runItem(
    plan: TransferPlan,
    item: TransferItem,
    operation: Operation,
    held: HeldJobLease
  ): Promise<TransferItemResult | undefined> {
    const prior = outcome(item)
    if (!isRunnableItem(item))
      return {
        item: structuredClone(item),
        success: prior === 'committed',
        error: item.error
      }
    /* oxlint-disable no-await-in-loop -- a retry ladder is sequential by definition: the next attempt exists because the last one failed */
    for (let attempt = 0; attempt <= 3; attempt++) {
      if (!(await this.#wait(plan, held))) break
      held.assertHeld()
      if (held.lost.aborted) throw new Error('Transfer lease lost')
      let wrote = false
      let stream: ReadableStream<Uint8Array> | undefined
      try {
        await this.#recheck(plan, item, operation, attempt > 0)
      } catch (error) {
        await this.#reviewRequired(plan, item, error, held)
        break
      }
      if (this.#paused) {
        if (!(await this.#wait(plan, held))) break
        attempt--
        continue
      }
      if (this.#stopped) break
      item.state = ItemState.InProgress
      item.outcome = undefined
      item.error = undefined
      item.attemptId = crypto.randomUUID()
      item.retryCount = attempt
      this.#itemStart.set(item.id, this.#clock())
      await this.#save(plan, ExecutionStatus.Running, held)
      this.#publish(plan, ExecutionStatus.Running)
      try {
        held.assertHeld()
        if (held.lost.aborted) throw new Error('Transfer lease lost')
        if (this.#stopped)
          throw new Error('Migration interrupted before payload access')
        stream = await operation.read?.(item)
        held.assertHeld()
        if (held.lost.aborted) throw new Error('Transfer lease lost')
        if (this.#stopped)
          throw new Error('Migration interrupted before destination write')
        if (operation.mechanism === PlanMechanism.Bytes && stream) {
          this.#readBytes.set(item.id, 0)
          this.#lastReadPublish = 0
          const size = resourceSize(item)
          stream = observeRead(stream, (chunkSize) => {
            const read = (this.#readBytes.get(item.id) ?? 0) + chunkSize
            this.#readBytes.set(item.id, read)
            const now = Date.now()
            // The moment the source ran dry is what `readMs` is measured to.
            if (read >= size && !this.#readDone.has(item.id))
              this.#readDone.set(item.id, this.#clock())
            if (now - this.#lastReadPublish >= 100 || read >= size) {
              this.#lastReadPublish = now
              this.#publish(plan, ExecutionStatus.Running)
            }
          })
        }
        wrote = true
        const result = await operation.transfer(
          plan,
          item,
          stream,
          async (uploaded) => {
            held.assertHeld()
            if (held.lost.aborted || this.#stopped)
              throw new Error(
                'Replacing this file paused before the old copy could be removed. Check both copies in your Sia app.'
              )
            item.objectId = uploaded.objectId
            item.acknowledgedObjectIds = [uploaded.objectId]
            await this.#save(plan, ExecutionStatus.Running, held)
            this.#publish(plan, ExecutionStatus.Running)
            held.assertHeld()
            if (held.lost.aborted || this.#stopped)
              throw new Error(
                'Replacing this file was interrupted before the old copy could be removed. Check both copies in your Sia app.'
              )
          }
        )
        item.acknowledgedObjectIds = result.acknowledgedObjectIds?.slice()
        if (result.objectId) item.objectId = result.objectId
        this.#recordTimings(item, result.timings)
        if (result.success) {
          if (
            result.receipt &&
            result.objectId &&
            item.selection.kind === SelectionKind.File &&
            item.selection.output
          )
            item.receipt = structuredClone(result.receipt)
          item.state = ItemState.Completed
          item.outcome = { kind: OUTCOME.committed }
          item.retryable = false
        } else {
          const known =
            result.effect === 'not-committed' &&
            !result.objectId &&
            !result.acknowledgedObjectIds?.length
          item.state = ItemState.Failed
          item.error = result.error ?? 'Unknown write error'
          item.outcome = known
            ? {
                kind: OUTCOME.knownNotCommitted,
                reason: NOT_COMMITTED.destinationRejected
              }
            : { kind: OUTCOME.unknown }
          item.retryable =
            known &&
            result.retryable === true &&
            !(
              item.selection.kind === SelectionKind.File &&
              item.selection.conflict
            )
        }
      } catch (error) {
        item.state = ItemState.Failed
        item.error = messageOf(error)
        item.outcome = wrote
          ? { kind: OUTCOME.unknown }
          : {
              kind: OUTCOME.knownNotCommitted,
              reason: this.#stopped
                ? NOT_COMMITTED.interrupted
                : NOT_COMMITTED.sourceReadFailed
            }
        item.retryable =
          !wrote &&
          !this.#stopped &&
          operation.mechanism === PlanMechanism.Bytes
      }
      this.#readBytes.delete(item.id)
      if (item.state === ItemState.Failed && stream && !stream.locked)
        await stream.cancel(item.error).catch(() => {})
      try {
        await this.#save(plan, ExecutionStatus.Running, held)
      } catch (error) {
        // The existing durable intent survives: a speculative terminal record does not
        // overwrite it, and no second destination write is admitted.
        item.state = ItemState.Failed
        item.outcome = { kind: OUTCOME.unknown }
        item.retryable = false
        const failure = new Error(
          `Couldn’t save the upload result: ${messageOf(error)}. The outcome is unknown. Check your Sia app before another upload.`,
          { cause: error }
        )
        this.#publish(
          plan,
          ExecutionStatus.NeedsReconciliation,
          false,
          failure.message
        )
        throw failure
      }
      this.#publish(plan, ExecutionStatus.Running)
      if (!item.retryable || attempt === 3 || this.#stopped) break
      await delay(1000 * 2 ** attempt)
    }
    /* oxlint-enable no-await-in-loop */
    if (outcome(item))
      return {
        item: structuredClone(item),
        success: outcome(item) === OUTCOME.committed,
        error: item.error,
        objectId: item.objectId
      }
    return undefined
  }
  /**
   * Sequential plan for a destination that packs several copies per commit.
   *
   * Consecutive plain copies become groups in plan order, so grouped and
   * ungrouped work keep the order the person reviewed. A group runs alone
   * because its commit is one destination operation anyway, and a group item the
   * destination refused without committing is retried on its own afterwards.
   */
  async #runGroupedPlan(
    plan: TransferPlan,
    operation: Operation,
    held: HeldJobLease,
    results: TransferItemResult[]
  ): Promise<void> {
    const limits = this.#grouping
    if (!limits) throw new Error('Grouped writes require grouping limits')
    const order = new Map<string, number>()
    plan.items.forEach((item, index) => order.set(item.id, index))
    const settled = new Map<string, TransferItemResult>()
    for (const item of plan.items)
      if (!isRunnableItem(item))
        settled.set(item.id, {
          item: structuredClone(item),
          success: outcome(item) === OUTCOME.committed,
          error: item.error
        })
    // A reviewed replacement joins the block when the destination can split its
    // upload from its delete. Anything else keeps its own commit, because the
    // group contract knows how to upload and nothing else.
    const canGroupReplacement =
      !!operation.stageGroupedReplacement &&
      !!operation.finishGroupedReplacement
    const groupable = (item: TransferItem) =>
      item.selection.kind === SelectionKind.File &&
      (!item.selection.conflict ||
        (canGroupReplacement &&
          item.selection.conflict.action === 'overwrite-current'))
    // Group every plain copy, including ones that are not consecutive: a single reviewed
    // replacement in the middle of a folder must not cost its neighbours their
    // shared slab. A group runs at the position of its first member.
    const groupableItems = plan.items.filter(
      (item) => isRunnableItem(item) && groupable(item)
    )
    const byId = new Map(groupableItems.map((item) => [item.id, item]))
    const planned = planWriteGroups(
      groupableItems.map((item) => {
        const file = fileOf(item)
        return { id: item.id, path: file.path, size: file.size }
      }),
      limits
    )
    const groupOf = new Map<string, TransferItem[]>()
    for (const group of planned) {
      const members = group.items.map((item) => byId.get(item.id)!)
      groupOf.set(members[0]!.id, members)
    }
    const grouped = new Set<string>()
    for (const members of groupOf.values())
      for (const member of members) grouped.add(member.id)
    const steps: ({ group: TransferItem[] } | { item: TransferItem })[] = []
    for (const item of plan.items) {
      if (!isRunnableItem(item)) continue
      const members = groupOf.get(item.id)
      if (members) {
        steps.push({ group: members })
        continue
      }
      if (grouped.has(item.id)) continue
      steps.push({ item })
    }

    const retries: TransferItem[] = []
    let halted = false
    /**
     * Bins on rails.
     *
     * A bin is dispatched whole, so the rail count is how many bins are in flight at
     * once: two on a device with memory for two commits. An uncertain block stops new
     * dispatches and leaves a bin already sent to finish, because that commit will
     * answer or it will not.
     */
    /**
     * Replacements first, as a wave.
     *
     * A replacement uploads before it deletes, so its old copy stays pinned beside
     * the new one until that delete lands. The steps that free space therefore run
     * as their own wave: every one has settled, deletes included, before a step
     * that only adds is dispatched. That is what makes the peak space of a run the
     * replacement uploads plus whatever the adds need beyond what was freed.
     *
     * A wave is skipped when it is empty, so a plan that only replaces or only
     * adds runs exactly as it did, one dispatch loop and no barrier.
     */
    const stepsThatFree = (
      step: { group: TransferItem[] } | { item: TransferItem }
    ) => ('group' in step ? step.group : [step.item]).some(freesSpaceOnCommit)
    const freeing = steps.filter(stepsThatFree)
    const waves =
      freeing.length === 0 || freeing.length === steps.length
        ? [steps]
        : [freeing, steps.filter((step) => !stepsThatFree(step))]
    const rails = Math.max(1, Math.min(this.#rails, steps.length))
    const next = () => (halted || this.#stopped ? undefined : waves[0]?.shift())
    const runStep = async (
      step: { group: TransferItem[] } | { item: TransferItem }
    ) => {
      if ('item' in step) {
        const result = await this.#runItem(plan, step.item, operation, held)
        if (result) settled.set(step.item.id, result)
        else if (step.item.outcome)
          settled.set(step.item.id, this.#itemResult(step.item))
        if (step.item.outcome?.kind === OUTCOME.unknown)
          halted = this.#haltOnUncertain(plan, [step.item])
        return
      }
      const groupResult = await this.#runGroup(
        plan,
        step.group,
        operation,
        held
      )
      for (const result of groupResult.results)
        settled.set(result.item.id, result)
      retries.push(...groupResult.retry)
      if (groupResult.halt) halted = true
    }
    /* oxlint-disable no-await-in-loop -- a wave finishes before the next begins, and each step decides the next one */
    while (waves.length) {
      await Promise.all(
        Array.from({ length: rails }, async () => {
          for (let step = next(); step; step = next()) await runStep(step)
        })
      )
      // A finished wave leaves its dispatchers with nothing to take, so the next
      // wave's loops are the ones that reach it.
      waves.shift()
      if (halted || this.#stopped) break
    }
    /* oxlint-enable no-await-in-loop */
    /* oxlint-disable no-await-in-loop -- retries are attempted one at a time, so a second cannot overtake the first */
    for (const item of retries) {
      if (halted || this.#stopped) break
      const result = await this.#runItem(plan, item, operation, held)
      if (result) settled.set(item.id, result)
      else if (item.outcome) settled.set(item.id, this.#itemResult(item))
      if (item.outcome?.kind === OUTCOME.unknown)
        halted = this.#haltOnUncertain(plan, [item])
    }
    /* oxlint-enable no-await-in-loop */
    results.push(
      ...[...settled.values()].sort(
        (left, right) =>
          (order.get(left.item.id) ?? 0) - (order.get(right.item.id) ?? 0)
      )
    )
  }
  #itemResult(item: TransferItem): TransferItemResult {
    return {
      item: structuredClone(item),
      success: item.outcome?.kind === OUTCOME.committed,
      error: item.error,
      objectId: item.objectId
    }
  }
  /** Pool over independent items. Admission stops at the first uncertain outcome,
   * and work in flight drains before this returns. */
  async #runPool(
    plan: TransferPlan,
    operation: Operation,
    held: HeldJobLease,
    concurrency: number,
    results: TransferItemResult[]
  ): Promise<void> {
    if (operation.transferGroup && this.#grouping)
      return this.#runGroupedPlan(plan, operation, held, results)
    // Items are independent. A stored plan rejects duplicate paths, so two items
    // cannot target one destination path at once, and reviewed replacements overlap
    // like any other copy.
    const order = new Map<string, number>()
    plan.items.forEach((item, index) => order.set(item.id, index))
    const collected: TransferItemResult[] = []
    const queue: TransferItem[] = []
    for (const item of plan.items) {
      if (isRunnableItem(item)) queue.push(item)
      else
        collected.push({
          item: structuredClone(item),
          success: outcome(item) === OUTCOME.committed,
          error: item.error
        })
    }
    const inFlight = new Map<Promise<void>, TransferItem>()
    let halted = false
    let next = 0
    let wave = queue
    /** Whether another item of this wave may start now. */
    const admitsMore = () =>
      !halted &&
      !this.#stopped &&
      inFlight.size < concurrency &&
      next < wave.length
    /**
     * Replacements first, as a wave.
     *
     * Without grouping every copy is its own commit, and the order still decides
     * what fits: a replacement frees its old copy when its delete lands, so the
     * copies that free run to completion before one that only adds starts. A plan
     * that only replaces or only adds is one wave, which is the whole queue.
     */
    const freeing = queue.filter(freesSpaceOnCommit)
    const waves =
      freeing.length === 0 || freeing.length === queue.length
        ? [queue]
        : [freeing, queue.filter((item) => !freesSpaceOnCommit(item))]
    /* oxlint-disable no-await-in-loop -- a wave finishes before the next begins, and the loop waits for a rail to free up */
    for (const items of waves) {
      wave = items
      next = 0
      for (;;) {
        while (admitsMore()) {
          const item = wave[next++]!
          const work = this.#runItem(plan, item, operation, held).then(
            (result) => {
              if (result) collected.push(result)
              if (result?.item.outcome?.kind === OUTCOME.unknown)
                halted = this.#haltOnUncertain(plan, [result.item])
            }
          )
          inFlight.set(work, item)
          // The race below handles the failure. This keeps the map accurate and must
          // not create a second rejected promise that nobody awaits.
          void work.then(
            () => {
              inFlight.delete(work)
            },
            () => {
              inFlight.delete(work)
            }
          )
        }
        if (!inFlight.size) break
        await Promise.race(inFlight.keys())
      }
      if (halted || this.#stopped) break
    }
    /* oxlint-enable no-await-in-loop */
    collected.sort(
      (left, right) =>
        (order.get(left.item.id) ?? 0) - (order.get(right.item.id) ?? 0)
    )
    results.push(...collected)
  }
  /** Replacements and version choices mutate one path's observed state, so
   * they stay serial; independent copies may overlap. */
}
