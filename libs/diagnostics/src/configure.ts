import {
  configureSync,
  fingersCrossed,
  getConsoleSink,
  type Drainable,
  type LogRecord,
  type Sink
} from '@logtape/logtape'
import { createMemorySink, DEFAULT_SIZE, type MemorySink } from './memory'
import {
  createSecretList,
  MAX_STORED_TEXT,
  redacting,
  redactRecord
} from './redact'
import {
  attachWorkerLogging,
  recordFromWire,
  type WorkerMessages
} from './receive'
import { loggersFor } from './loggers'
import type { WireRecord } from './forward'

/** Ids the configuration gives its sinks, so a logger config can name them. */
const MEMORY = 'memory'
const CONSOLE = 'console'
const EXTRA = 'extra'

export interface DiagnosticsOptions {
  /** The spec from the URL, the browser, or the build. Nothing else decides. */
  readonly spec?: string
  /** A sink of the caller's own: a test's collector, or a future remote one. */
  readonly sink?: Sink
  /** How many records a download carries. */
  readonly size?: number
  /**
   * Whether this configuration prints. A worker has nowhere to print to, and a
   * test that collects records does not want them in its output.
   */
  readonly console?: boolean
}

/**
 * The configured logger, as the app can ask about it.
 *
 * Records are held once: a worker's records are fed through the same sinks, so a
 * download reads as one timeline rather than one per thread.
 */
export interface Diagnostics {
  readonly spec: string
  readonly records: () => readonly LogRecord[]
  readonly receive: (record: WireRecord) => void
  /**
   * Names a value the logger must never write: a recovery phrase, an app key, a
   * token. A message may quote it under a key that says nothing about what it is.
   */
  readonly suspect: (value: unknown) => void
  /** Watches a worker for as long as it lives. Returns the way to stop. */
  readonly watch: (worker: WorkerMessages) => () => void
  readonly clear: () => void
}

/**
 * A console sink that shows the trail once something is worth showing.
 *
 * `fingersCrossed` is LogTape's own answer to "keep the boring part, print it when
 * it matters": a `warning` prints the `debug` records that led to it, and a quiet
 * session prints nothing. The buffer is bounded because a tab can run for days.
 */
function consoleWithTrail(): Sink {
  const sink = getConsoleSink() as Sink
  const drainable = Object.assign(sink, {
    drain: () => Promise.resolve()
  }) as Sink & Drainable
  return fingersCrossed(drainable, {
    triggerLevel: 'warning',
    maxBufferSize: 50,
    afterTrigger: 'passthrough'
  })
}

export function configureDiagnostics(
  options: DiagnosticsOptions = {}
): Diagnostics {
  const spec = options.spec ?? ''
  const secrets = createSecretList()
  const memory: MemorySink = createMemorySink(options.size ?? DEFAULT_SIZE)
  // What the window holds is a bounded copy: a record is the caller's object, and a
  // shard buffer is 64 MB, so the shape and the length are settled on the way in.
  // What it does not settle on the way in is the named secrets — a key typed a
  // minute from now has to scrub a record from a minute ago — so those are applied
  // when the records are read.
  const bounded = redacting(memory, () => [], MAX_STORED_TEXT)
  const sinks: Record<string, Sink> = { [MEMORY]: bounded }
  const reached: Sink[] = [bounded]
  if (options.console !== false) {
    sinks[CONSOLE] = redacting(consoleWithTrail(), secrets.values)
    reached.push(sinks[CONSOLE])
  }
  if (options.sink) {
    sinks[EXTRA] = redacting(options.sink, secrets.values)
    reached.push(sinks[EXTRA])
  }
  const ids = Object.keys(sinks)

  configureSync({ sinks, loggers: loggersFor(spec, ids) })

  const diagnostics: Diagnostics = {
    spec,
    records: () =>
      memory.records().map((record) => redactRecord(record, secrets.values())),
    receive(wire) {
      const record = recordFromWire(wire)
      for (const sink of reached) sink(record)
    },
    watch: (worker) =>
      attachWorkerLogging(worker, (wire) => diagnostics.receive(wire)),
    suspect: secrets.add,
    clear: memory.clear
  }
  current = diagnostics
  return diagnostics
}

let current: Diagnostics | undefined

/** The configuration that is in force, if the app has made one. */
export function currentDiagnostics(): Diagnostics | undefined {
  return current
}

/**
 * The spec a worker should be given.
 *
 * A worker has its own module instance and therefore no configuration of its own;
 * it filters with the app's spec so a silenced category never pays for a message.
 */
export function workerLogSpec(): string {
  return current?.spec ?? ''
}

/** Test seam: forget the configuration without touching the sinks. */
export function forgetDiagnostics(): void {
  current = undefined
}
