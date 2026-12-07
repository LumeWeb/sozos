import { absentProfile } from '@sozos/performance'
import { getLogger } from '@logtape/logtape'
/** Main-thread session facades; the worker owns native SDK state and stream admission. */
import * as Comlink from 'comlink'
import { currentDiagnostics, SPEC_KEY, workerLogSpec } from '@sozos/diagnostics'
import { isAdmissionRejected } from './admission'
export { isAdmissionRejected } from './admission'
import { ownSource } from './owned-source'
import type {
  AppMetadata,
  DestinationAccount,
  EndpointBinding,
  ObservedDestinationFile
} from '@sozos/contracts'
import { DEFAULT_INDEXER_URL } from '@sozos/contracts'
import type { Meter } from '@sozos/contracts'
import type {
  SiaPackedWriter,
  PackedWriteResult,
  SendingProgress,
  GroupedPackedWrite,
  ReferenceCopyClient,
  ReferenceCopyResult,
  Span
} from '@sozos/contracts'

type Write = SiaPackedWriter['writePacked']
// Progress travels as a plain message; the worker owns the SDK callback.
type WriteGroup = NonNullable<SiaPackedWriter['writeGroup']>
/** What a write may send across the boundary: a meter carries functions. */
type WriteOptionsSent = Omit<NonNullable<Parameters<Write>[2]>, 'meter'>
type WriteGroupOptionsSent = Omit<
  NonNullable<Parameters<WriteGroup>[1]>,
  'meter'
>
export interface RegistrationOptions {
  existingOnly?: boolean
}
import type { ConnectionId, SessionId, WorkerConnection } from './addresses'

export interface WorkerApi {
  initSia(): Promise<void>
  describe(sessionId: SessionId): Promise<EndpointBinding>
  /** What the account behind a session may pin, and what it has pinned. */
  account(sessionId: SessionId): Promise<DestinationAccount>
  inspectExisting(
    sessionId: SessionId,
    paths: readonly string[]
  ): Promise<readonly ObservedDestinationFile[]>
  deleteObject(sessionId: SessionId, id: string): Promise<void>
  inspectReference(
    sourceId: SessionId,
    destinationId: SessionId,
    objectId: string
  ): ReturnType<ReferenceCopyClient['inspect']>
  copyReference(
    sourceId: SessionId,
    destinationId: SessionId,
    ...args: Parameters<ReferenceCopyClient['copy']>
  ): ReturnType<ReferenceCopyClient['copy']>
  generateRecoveryPhrase(): Promise<string>

  connect(
    endpoint: string,
    appMeta: AppMetadata,
    options?: RegistrationOptions
  ): Promise<WorkerConnection>
  waitForApproval(connectionId: ConnectionId): Promise<void>
  register(
    connectionId: ConnectionId,
    phrase: string,
    options?: RegistrationOptions
  ): Promise<SessionHandoff>
  reconnect(
    endpoint: string,
    appMeta: AppMetadata,
    appKey: Uint8Array
  ): Promise<SessionHandoff>
  /** Receiver owns the incoming stream on every path, including rejection.
   * Receiver cancellation does not attest original transferred-producer completion.
   */
  writePacked(
    sessionId: SessionId,
    data: Parameters<Write>[0],
    metadata: Parameters<Write>[1],
    options: WriteOptionsSent
  ): Promise<PackedWriteResult>
  /** One packed upload for several objects. Every received stream is owned and
   * released by the receiver, including the ones the packer never reached.
   */
  writeGroupPacked(
    sessionId: SessionId,
    writes: readonly GroupedPackedWrite[],
    options: WriteGroupOptionsSent
  ): Promise<readonly PackedWriteResult[]>
  /** Fence admission; drain native operations and currently received stream cleanup.
   * Raw RPC users must separately own their original transferred producer's drain.
   */
  retire(): Promise<void>
}
/** The calls a session can answer, read from the writer it borrowed. */
export interface SessionCapabilities {
  writePacked: boolean
  writeGroup: boolean
  inspectExisting: boolean
  deleteObject: boolean
  account: boolean
}
/** A session's address and the calls it can answer, from the call that created it. */
export interface SessionHandoff {
  id: SessionId
  capabilities: SessionCapabilities
}
export interface SiaTransport {
  initSia(): Promise<void>
  generateRecoveryPhrase(): Promise<string>
  connect(appMeta: AppMetadata, options?: RegistrationOptions): Promise<string>
  waitForApproval(): Promise<void>
  register(
    phrase: string,
    options?: RegistrationOptions
  ): Promise<SiaPackedWriter>
  reconnect(appKey: Uint8Array, appMeta: AppMetadata): Promise<SiaPackedWriter>
  /** Orderly drain; can wait indefinitely for admitted native work. */
  close(): Promise<void>
  /** Forced abandonment; pending native effects remain unknown. */
  dispose(): void
}

/** Own one worker per job, including when a Worker is supplied by the caller.
 * close/dispose retire the whole owner, including every facade and session.
 */
const log = getLogger(['sozos', 'sia', 'worker'])

export class BrowserSiaTransport implements SiaTransport {
  private worker: Worker
  private api: Comlink.Remote<WorkerApi>
  private disposed = false
  private retiring = false
  private initialized: Promise<void> | undefined
  private closed = new AbortController()
  private pending = new Set<Promise<unknown>>()
  private sourceFailures: unknown[] = []
  private closing: Promise<void> | undefined
  // One interactive approval flow; resulting sessions retain independent addresses.
  private flow:
    | {
        id: ConnectionId
        phase: 'awaiting' | 'waiting' | 'approved' | 'registering'
      }
    | undefined
  private connecting = false
  private sessionIds = new WeakMap<SiaPackedWriter, SessionId>()
  private stopLogging: (() => void) | undefined

  constructor(
    private endpoint = DEFAULT_INDEXER_URL,
    worker?: Worker,
    /**
     * The recorder of the run that asked for a measurement.
     *
     * A hand-off happens on this side of the boundary, so it is written to the run
     * that asked rather than to a recorder of the transport's own, which no report
     * would ever read.
     */
    private readonly meter?: () => Meter | undefined
  ) {
    this.worker =
      worker ??
      new Worker(new URL('./sia-worker.ts', import.meta.url), {
        type: 'module'
      })
    this.api = Comlink.wrap<WorkerApi>(this.worker)
    // A worker is a separate module instance with no configuration of its own:
    // it is told what to send, and its records arrive through the same sinks as
    // this thread's. Messages are ordered, so this lands before the first RPC.
    const spec = workerLogSpec()
    if (spec !== '') this.worker.postMessage({ [SPEC_KEY]: spec })
    this.stopLogging = currentDiagnostics()?.watch(this.worker)
  }
  /**
   * Shard uploads are reported from inside the worker, where the SDK lives:
   * a callback cannot be structured-cloned across the RPC boundary, so the
   * worker posts and this listens. Messages carry a marker Comlink ignores.
   */
  onWriteProgress(
    callback: (progress: SendingProgress) => void,
    progressId?: string
  ): () => void {
    const listener = (event: MessageEvent) => {
      const data = event.data as {
        sozosSending?: SendingProgress
        sozosSendingId?: string
      } | null
      if (!data || typeof data !== 'object' || !data.sozosSending) return
      // Two commits can report at once; only the one that asked is this sink's.
      if (progressId !== undefined && data.sozosSendingId !== progressId) return
      callback(data.sozosSending)
    }
    this.worker.addEventListener('message', listener)
    return () => this.worker.removeEventListener('message', listener)
  }
  /** Runs an RPC with the caller's progress sink attached, never sent over the wire. */
  private observing<T, O extends object>(
    options: (O & { onSending?(progress: SendingProgress): void }) | undefined,
    work: (sent: O) => Promise<T>
  ): Promise<T> {
    if (!options) return work(undefined as unknown as O)
    const sink = options.onSending
    // A sink and a meter are state this side owns; what crosses is what a worker
    // can clone, which is the rest of the options.
    const {
      onSending: _sent,
      meter: _measured,
      onSpans: _spans,
      ...sent
    } = options as O & {
      onSending?: unknown
      meter?: unknown
      onSpans?: unknown
    }
    if (!sink) return work(sent as O)
    // The worker echoes this back with every shard report, so this sink hears only
    // the upload it belongs to.
    const progress = crypto.randomUUID()
    const stop = this.onWriteProgress(sink, progress)
    return work({ ...sent, progress } as O).finally(stop)
  }
  /**
   * The spans a write posts while it runs, gathered for the call that asked.
   *
   * A meter carries functions and cannot cross the boundary, so the worker posts
   * plain data on the channel it already uses for shard reports; the trace the
   * caller sent is echoed back, so a second upload is never this one's report.
   */
  private spanSink(trace: string | undefined): {
    spans(): readonly Span[]
    stop(): void
  } {
    const spans: Span[] = []
    if (trace === undefined) return { spans: () => spans, stop() {} }
    const listener = (event: Event) => {
      const data = (event as MessageEvent).data as
        { sozosSpans?: readonly Span[]; sozosTrace?: string } | undefined
      if (!data?.sozosSpans || data.sozosTrace !== trace) return
      spans.push(...data.sozosSpans)
    }
    this.worker.addEventListener('message', listener)
    return {
      spans: () => spans,
      stop: () => this.worker.removeEventListener('message', listener)
    }
  }
  private assertOpen() {
    if (this.disposed) throw new Error('Sia transport is disposed')
    if (this.retiring) throw new Error('Sia transport is closing/retiring')
  }
  private assertInteractiveIdle() {
    if (this.pending.size) throw new Error('A Sia RPC is already in progress')
  }
  private observe<T>(work: PromiseLike<T>): Promise<T> {
    const observed = new Promise<T>((resolve, reject) => {
      const aborted = () => {
        this.closed.signal.removeEventListener('abort', aborted)
        reject(this.closed.signal.reason)
      }
      this.closed.signal.addEventListener('abort', aborted, { once: true })
      if (this.closed.signal.aborted) aborted()
      void Promise.resolve(work).then(
        (value) => {
          this.closed.signal.removeEventListener('abort', aborted)
          resolve(value)
        },
        (error) => {
          this.closed.signal.removeEventListener('abort', aborted)
          reject(error)
        }
      )
    })
    this.pending.add(observed)
    void observed.then(
      () => this.pending.delete(observed),
      () => this.pending.delete(observed)
    )
    return observed
  }
  async initSia(): Promise<void> {
    this.assertOpen()
    this.initialized ??= this.observe(this.api.initSia()).catch(
      (error: unknown) => {
        this.initialized = undefined
        // The sentence a person sees is the same whatever happened, which is the
        // reason to record the reason: a blocked `wasm-unsafe-eval` and a missing
        // network path read identically on the panel.
        log.warning('the Sia SDK did not initialize: {reason}', {
          reason:
            error instanceof Error
              ? `${error.name}: ${error.message}`
              : String(error)
        })
        throw new Error(
          'Failed to initialize Sia SDK. Please refresh the page.'
        )
      }
    )
    await this.initialized
  }
  async generateRecoveryPhrase(): Promise<string> {
    await this.initSia()
    this.assertOpen()
    return this.observe(this.api.generateRecoveryPhrase())
  }
  async connect(
    appMeta: AppMetadata,
    options?: RegistrationOptions
  ): Promise<string> {
    this.assertOpen()
    if (this.connecting || this.flow)
      throw new Error('A Sia connection is already pending')
    this.assertInteractiveIdle()
    this.connecting = true
    try {
      const result = await this.observe(
        options
          ? this.api.connect(this.endpoint, appMeta, options)
          : this.api.connect(this.endpoint, appMeta)
      )
      this.assertOpen()
      this.flow = { id: result.connectionId, phase: 'awaiting' }
      return result.approvalUrl
    } finally {
      this.connecting = false
    }
  }
  private connection() {
    this.assertOpen()
    if (!this.flow) throw new Error('No pending Sia connection')
    return this.flow
  }
  async waitForApproval(): Promise<void> {
    const flow = this.connection()
    if (flow.phase !== 'awaiting')
      throw new Error('Sia approval is already waiting or completed')
    this.assertInteractiveIdle()
    flow.phase = 'waiting'
    try {
      await this.observe(this.api.waitForApproval(flow.id))
      flow.phase = 'approved'
    } catch (error) {
      if (isAdmissionRejected(error)) flow.phase = 'awaiting'
      else if (this.flow === flow) this.flow = undefined
      throw error
    }
  }
  private session({ id, capabilities }: SessionHandoff): SiaPackedWriter {
    // A session from this transport is a packed writer: every consumer hands the
    // facade to a coordinator that writes, so a writer that cannot take bytes has
    // no representation as one and is refused at admission. The worker's API
    // serves reference-only writers; the transport is the write facade.
    if (!capabilities.writePacked || !capabilities.writeGroup)
      throw new Error('A Sia session without a packed writer cannot be served')
    const facade: SiaPackedWriter = {
      describe: async () => {
        this.assertOpen()
        return this.observe(this.api.describe(id))
      },
      ...(capabilities.inspectExisting
        ? {
            inspectExisting: async (paths: readonly string[]) => {
              this.assertOpen()
              return this.observe(
                this.api.inspectExisting(id, structuredClone(paths))
              )
            }
          }
        : {}),
      ...(capabilities.account
        ? {
            account: async () => {
              this.assertOpen()
              return this.observe(this.api.account(id))
            }
          }
        : {}),
      ...(capabilities.deleteObject
        ? {
            deleteObject: async (objectId: string) => {
              this.assertOpen()
              return this.observe(this.api.deleteObject(id, objectId))
            }
          }
        : {}),
      writePacked: async (data, metadata, options) => {
        this.assertOpen()
        // A meter carries functions, so the caller could not post one here. A trace
        // means the caller is collecting, and only then does the worker measure its
        // own side and hand the spans back as plain data.
        const measured =
          options.trace === undefined ? undefined : this.meter?.()
        const source = ownSource(
          data,
          this.closed.signal,
          measured ?? absentProfile,
          options.trace
        )
        const gathered = this.spanSink(options.trace)
        const writing = (async () => {
          let reason: unknown = new Error('Sia RPC settled before source EOF')
          try {
            const result = await this.observing<
              PackedWriteResult,
              NonNullable<Parameters<Write>[2]>
            >(options, (sent) =>
              this.api.writePacked(
                id,
                Comlink.transfer(source.stream, [source.stream]),
                metadata,
                sent
              )
            )
            if (!result.success) reason = new Error(result.error)
            return result
          } catch (error) {
            reason = error
            throw error
          } finally {
            // The spans are handed over before the call settles, so a failure is
            // never the case that arrives without its measurement.
            gathered.stop()
            options.onSpans?.(gathered.spans())
            try {
              await source.settle(reason)
            } catch (error) {
              this.sourceFailures.push(error)
            }
          }
        })()
        // The observation/close barrier includes original producer settlement,
        // including the receiver's cancellation and RPC acknowledgement.
        return this.observe<PackedWriteResult>(writing)
      },
      writeGroup: async (writes, options) => {
        this.assertOpen()
        const measured =
          options.trace === undefined ? undefined : this.meter?.()
        const owned: {
          metadata: (typeof writes)[number]['metadata']
          source: ReturnType<typeof ownSource>
        }[] = []
        try {
          for (const write of writes)
            owned.push({
              metadata: write.metadata,
              source: ownSource(
                write.data,
                this.closed.signal,
                measured ?? absentProfile,
                // One hand-off per file, so its trace is that file and not the
                // group the commit runs under.
                write.metadata.id
              )
            })
        } catch (error) {
          // A stream that cannot be taken leaves the ones before it holding their
          // producers, so each is settled before the refusal reaches the caller.
          for (const entry of owned) {
            // oxlint-disable-next-line no-await-in-loop
            await entry.source.settle(error).catch(() => {})
          }
          throw error
        }
        const gathered = this.spanSink(options.trace)
        const writing = (async () => {
          let reason: unknown = new Error(
            'Sia grouped RPC settled before every source reached EOF'
          )
          try {
            const results = await this.observing<
              readonly PackedWriteResult[],
              NonNullable<Parameters<WriteGroup>[1]>
            >(options, (sent) =>
              this.api.writeGroupPacked(
                id,
                Comlink.transfer(
                  owned.map((entry) => ({
                    metadata: entry.metadata,
                    data: entry.source.stream
                  })),
                  owned.map((entry) => entry.source.stream)
                ),
                sent
              )
            )
            const failure = results.find((result) => !result.success)
            if (failure && !failure.success) reason = new Error(failure.error)
            return results
          } catch (error) {
            reason = error
            throw error
          } finally {
            gathered.stop()
            options.onSpans?.(gathered.spans())
            for (const entry of owned) {
              try {
                // oxlint-disable-next-line no-await-in-loop
                await entry.source.settle(reason)
              } catch (error) {
                this.sourceFailures.push(error)
              }
            }
          }
        })()
        // The close barrier includes every original producer's settlement alongside
        // the receivers' acknowledgements.
        return this.observe<readonly PackedWriteResult[]>(writing)
      }
    }
    this.sessionIds.set(facade, id)
    return facade
  }
  /** Both facades must belong to this owner; selectors do not confer authorization. */
  referenceCopy(
    source: SiaPackedWriter,
    destination: SiaPackedWriter
  ): ReferenceCopyClient {
    this.assertOpen()
    const s = this.sessionIds.get(source),
      d = this.sessionIds.get(destination)
    if (!s || !d)
      throw new Error('Reference sessions must belong to the same worker owner')
    return {
      describe: async () => {
        this.assertOpen()
        const sourceBinding = structuredClone(
          await this.observe(this.api.describe(s))
        )
        this.assertOpen()
        const destinationBinding = structuredClone(
          await this.observe(this.api.describe(d))
        )
        this.assertOpen()
        return { source: sourceBinding, destination: destinationBinding }
      },
      inspect: async (id) => {
        this.assertOpen()
        return this.observe(this.api.inspectReference(s, d, id))
      },
      copy: async (...args) => {
        this.assertOpen()
        return this.observe<ReferenceCopyResult>(
          this.api.copyReference(s, d, ...args)
        )
      }
    }
  }
  async register(
    phrase: string,
    options?: RegistrationOptions
  ): Promise<SiaPackedWriter> {
    const flow = this.connection()
    if (flow.phase !== 'approved')
      throw new Error('Sia approval must complete before registration')
    this.assertInteractiveIdle()
    flow.phase = 'registering'
    try {
      const handoff = await this.observe(
        options
          ? this.api.register(flow.id, phrase, options)
          : this.api.register(flow.id, phrase)
      )
      this.assertOpen()
      if (this.flow === flow) this.flow = undefined
      return this.session(handoff)
    } catch (error) {
      // Only explicit wire evidence proves the native attempt never started.
      if (isAdmissionRejected(error)) flow.phase = 'approved'
      else if (this.flow === flow) this.flow = undefined
      throw error
    }
  }

  async reconnect(
    appKey: Uint8Array,
    appMeta: AppMetadata
  ): Promise<SiaPackedWriter> {
    this.assertOpen()
    const handoff = await this.observe(
      this.api.reconnect(this.endpoint, appMeta, appKey)
    )
    this.assertOpen()
    return this.session(handoff)
  }
  /** Join native retirement, addressed RPCs and original sources; never rollback or reclassify effects. */
  close(): Promise<void> {
    if (this.closing) return this.closing
    if (this.disposed)
      return Promise.reject(
        new Error(
          'The Sia connection closed. Some file outcomes are unknown. Check your Sia app before trying again.'
        )
      )
    this.retiring = true
    const admitted = [...this.pending]
    this.closing = (async () => {
      const [retired] = await Promise.allSettled([
        this.observe(this.api.retire())
      ])
      if (retired!.status === 'rejected') {
        // Keep admitted replies observable after a failed retirement. The caller may
        // explicitly abandon; a failure does not authorize killing live work.
        if (this.sourceFailures.length)
          throw new AggregateError(
            [retired!.reason, ...this.sourceFailures],
            'Sia transport cleanup failed'
          )
        throw retired!.reason
      }
      await Promise.allSettled(admitted)
      if (this.disposed) throw this.closed.signal.reason
      try {
        if (this.sourceFailures.length)
          throw new AggregateError(
            [...this.sourceFailures],
            'Source cleanup failed'
          )
      } finally {
        this.dispose()
      }
    })()
    return this.closing
  }
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stopLogging?.()
    this.stopLogging = undefined
    this.closed.abort(
      new Error(
        'The Sia connection closed. Pending file outcomes are unknown. Check your Sia app before trying again.'
      )
    )
    // Abandonment rejects observers; native completion and cleanup are not observed.
    this.worker.terminate()
  }
}
