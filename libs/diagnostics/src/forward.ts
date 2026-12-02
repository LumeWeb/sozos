import {
  configureSync,
  type LogLevel,
  type LogRecord,
  type Sink
} from '@logtape/logtape'
import { loggersFor } from './loggers'
import { redacting } from './redact'

/**
 * A record as it crosses the worker boundary.
 *
 * A `LogRecord` can hold a `Lazy` and any value a call site passed; the boundary
 * is `postMessage`, so what crosses is the scrubbed plain form and nothing else.
 */
export interface WireRecord {
  readonly category: readonly string[]
  readonly level: LogLevel
  readonly message: readonly unknown[]
  readonly properties: Record<string, unknown>
  readonly timestamp: number
}

/** Messages that carry a record. Comlink ignores them: they have no RPC id. */
export const RECORD_KEY = 'sozosLog'

/** The message that tells a worker which categories to send. */
export const SPEC_KEY = 'sozosLogSpec'

export type Post = (message: unknown) => void

export function toWire(record: LogRecord): WireRecord {
  return {
    category: [...record.category],
    level: record.level,
    message: [...record.message],
    properties: record.properties,
    timestamp: record.timestamp
  }
}

/**
 * A sink that hands each record to `post`.
 *
 * Wrap it in `redacting`: the worker's own sinks are the last place the values
 * are still whole, and a message that never leaves the tab is still a message a
 * person may paste into a bug report.
 */
export function forwardingSink(post: Post): Sink {
  return (record: LogRecord) => {
    try {
      post({ [RECORD_KEY]: toWire(record) })
    } catch {
      /* a tab that is not listening costs the worker nothing */
    }
  }
}

/**
 * The worker's whole logging configuration: one sink, the app's own spec.
 *
 * Filtering happens here rather than on the main thread, so a category the app
 * silenced never pays for a `postMessage`.
 */
export function configureForwarder(options: {
  spec: string
  post?: Post
}): void {
  const post: Post =
    options.post ??
    ((message) => {
      ;(globalThis as unknown as { postMessage?: Post }).postMessage?.(message)
    })
  configureSync({
    sinks: { forward: redacting(forwardingSink(post)) },
    loggers: loggersFor(options.spec, ['forward'])
  })
}

/**
 * Waits for the spec the main thread sends at spawn, then configures.
 *
 * Anything logged before the spec arrives is dropped by LogTape itself, which is
 * the correct order: the app has not said what it wants yet.
 */
export function installWorkerForwarder(
  options: {
    spec?: string
    post?: Post
  } = {}
): void {
  if (options.spec !== undefined) {
    configureForwarder({
      spec: options.spec,
      ...(options.post ? { post: options.post } : {})
    })
    return
  }
  // Through the member expression, never through a copy of it: a DOM method
  // called with no receiver throws `Illegal invocation`, and this runs at a
  // worker's module top level, where that throw lands before `expose()` and
  // hangs every RPC.
  const scope = globalThis as unknown as {
    addEventListener?: (
      type: string,
      listener: (event: MessageEvent) => void
    ) => void
  }
  if (!scope.addEventListener) return
  scope.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as { [SPEC_KEY]?: unknown } | null
    if (!data || typeof data !== 'object') return
    const spec = data[SPEC_KEY]
    if (typeof spec !== 'string') return
    configureForwarder({
      spec,
      ...(options.post ? { post: options.post } : {})
    })
  })
}
