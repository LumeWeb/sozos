/**
 * Where a copy spent its time.
 *
 * A copy is bytes moving through several places, and each one can be the reason
 * a person waits. The names below are the closed set those places are reported
 * under, so two runs can be compared and a report can say which one held the
 * time without a reader knowing the code.
 */

export const STAGE = {
  file: 'file',
  providerHeaders: 'provider-headers',
  providerFirstByte: 'provider-first-byte',
  providerDrain: 'provider-drain',
  slabAssemble: 'slab-assemble',
  slabHandoff: 'slab-handoff',
  commit: 'commit'
} as const

export type StageName = (typeof STAGE)[keyof typeof STAGE]

/**
 * The same names, in the order bytes pass through them.
 *
 * The order is read, not decorative: a stage that is waiting for its consumer is
 * downstream of it, and the verdict walks this list to name the one that held the
 * run. Insertion order is what carries it.
 */
export const STAGE_NAMES: readonly StageName[] = Object.values(STAGE)

/** What a span was measured against, in words a report can print. */
export interface SpanLabels {
  /** The drive adapter, such as `dropbox`, never an account or a file. */
  adapter?: string
  /** The public host the request reached. */
  host?: string
  /** The indexer a commit went to, as a host. */
  indexer?: string
  /** Shards the destination had to ask for again. */
  retries?: number
}

/** The thread a span ran on, which is what a trace viewer draws tracks from. */
export type SpanThread = 'main' | 'worker'

/** One measured interval, with the waits on either side of it. */
export interface Span {
  name: StageName
  /** The group this belongs to, which is one file and never its name. */
  trace: string
  thread: SpanThread
  /** Milliseconds on the wall clock, so a worker's spans sit beside the page's. */
  startedAt: number
  endedAt: number
  bytes: number
  /**
   * Bytes this span put on the wire, which for a commit is every shard it sent.
   *
   * A slab leaves the device as `DATA_SHARDS + PARITY_SHARDS` shards carrying one
   * slab of payload, so a measured commit states more sent than carried. Zero
   * when the stage sends nothing, or when nothing measured what it sent.
   */
  sentBytes: number
  /**
   * Time this span spent waiting for the party that produced the bytes, which
   * is how a slow source is told apart from a slow consumer of it.
   */
  waitOnProducerMs: number
  /** Time this span spent waiting for its own consumer to take the bytes. */
  waitOnConsumerMs: number
  labels: SpanLabels
}

/** The handle a measured interval is written through. */
export interface SpanHandle {
  /** Bytes this interval moved, counted as they arrive. */
  move(bytes: number): void
  /** Bytes this interval put on the wire, counted as they are sent. */
  sent(bytes: number): void
  /** Add time spent waiting for the producer. */
  waitedOnProducer(ms: number): void
  /** Add time spent waiting for the consumer. */
  waitedOnConsumer(ms: number): void
  /** Close the interval and keep it. Idempotent, so a `finally` may call it. */
  end(): void
}

/**
 * What a seam accepts when it is asked to report its own timing.
 *
 * The interface lives here so a package can be measured without depending on
 * the one that collects, and so a test can hand in a recorder of its own.
 */
export interface SpanContext {
  /** An opaque group, so spans of one file share it. Never a file name. */
  trace?: string
}

export interface Meter {
  begin(name: StageName, labels: SpanLabels, context?: SpanContext): SpanHandle
  /**
   * Spans measured somewhere this meter cannot reach.
   *
   * A destination behind a worker measures its own spans and hands them over as
   * plain data, because a meter carries functions and cannot cross that boundary.
   */
  record(spans: readonly Span[], thread?: SpanThread): void
}

/** One stage across every span that carried its name. */
export interface StageRollup {
  name: StageName
  spans: number
  bytes: number
  /** Bytes this stage put on the wire, which for a commit is every shard. */
  sentBytes: number
  /**
   * Wall time this stage held the run.
   *
   * Spans of one stage overlap when the run is on two rails, and the run is only
   * as long as the interval they cover between them, so this is their union.
   */
  seconds: number
  /** The same spans summed: the time spent in this stage across every rail. */
  railSeconds: number
  /** Bytes this stage moved per second of wall time it held. */
  bytesPerSecond: number
  waitOnProducerSeconds: number
  waitOnConsumerSeconds: number
  retries: number
}

/** One run, as the report states it. */
export interface RunSummary {
  files: number
  bytes: number
  seconds: number
  /** Bytes per second across the whole run, derived from the three above. */
  bytesPerSecond: number
}

/** What the browser would say about itself, or `unreported` where it will not. */
export interface RunEnvironment {
  cores: number
  memory: number | 'unreported'
  saveData: boolean
  /**
   * Whether the tab stayed in front of the person for the whole run.
   *
   * Read as the run's own fact rather than as the tab's state when the report was
   * built, because a run that was hidden for part of its life was slowed for that
   * part even when the person came back before it ended.
   */
  visible: boolean
}

/** Where the bytes came from, as far as a person needs to read a rate. */
export interface ProviderEnds {
  adapter: string | undefined
  host: string | undefined
}

/** Where the bytes went. */
export interface DestinationEnds {
  indexer: string | undefined
}

/** What this device was allowed to run at once. */
export interface DeviceEnds {
  rails: number
  uploadSlabs: number
}

/** The stage that held the run, and the numbers that say so. */
export interface PerformanceVerdict {
  limiter: StageName
  /** Share of the run's wall time the limiter held, from 0 to 1. */
  share: number
  /** Named when two stages are within a tenth of each other. */
  alsoHeld?: StageName
  /** What this stage reached at its best, when anything measured one. */
  ceilingBytesPerSecond?: number
  saturated: boolean
  /** Sentences, each citing a number in the report. */
  explains: string[]
}

export interface PerformanceReport {
  /** Bumped when the shape changes: 3 added `sentBytes`. */
  version: 3
  run: RunSummary
  environment: RunEnvironment
  stages: StageRollup[]
  provider: ProviderEnds
  destination: DestinationEnds
  device: DeviceEnds
  verdict: PerformanceVerdict
}

/**
 * One event of the trace format a browser profiler and Perfetto both read.
 *
 * `ts` and `dur` are microseconds, and `X` is the phase that carries both ends of
 * an interval in one event, so a span is one line of the file.
 */
export interface TraceEvent {
  name: string
  cat: string
  ph: 'X' | 'M'
  ts: number
  dur?: number
  pid: number
  tid: number
  args: Record<string, string | number | boolean>
}

export interface TraceDocument {
  traceEvents: TraceEvent[]
}
