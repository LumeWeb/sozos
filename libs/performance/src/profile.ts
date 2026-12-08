import { getLogger } from '@logtape/logtape'
import type {
  Meter,
  Span,
  SpanContext,
  SpanHandle,
  SpanLabels,
  SpanThread,
  StageName
} from '@sozos/contracts'

const log = getLogger(['sozos', 'perf'])

/**
 * The prefix every measurement carries.
 *
 * Measurements are written into the page's own performance timeline, under the
 * names of the User Timing API, so the browser profiler draws the stages of a
 * copy beside the rest of the page and `PerformanceObserver` sees them as they
 * close. The prefix is what lets this recorder find its own entries among any
 * other user timing a page has.
 */
const PREFIX = 'sozos:'

/** A meter whose spans can be read back as a report. */
export interface Profile extends Meter {
  spans(): readonly Span[]
  reset(): void
}

export interface ProfileOptions {
  /** Whether each closed span is also written to the log. */
  log?: boolean
  /**
   * Whether each closed span is written to this realm's performance timeline.
   *
   * The page publishes, so a profiler draws the stages of a copy beside the rest
   * of the page. A worker does not: its spans travel to the run as data, and a
   * timeline no report reads would only grow with the run.
   */
  publish?: boolean
}

/**
 * What a measurement carries besides its name and its two ends.
 *
 * It is the `detail` of the measure, so a profiler shows the payload, and a reader
 * of the timeline gets a span back from the same fields a recorder keeps.
 */
interface Detail {
  trace: string
  thread: SpanThread
  bytes: number
  sentBytes: number
  waitOnProducerMs: number
  waitOnConsumerMs: number
  labels: SpanLabels
}

function measure(
  name: StageName,
  start: number,
  end: number,
  detail: Detail
): void {
  performance.measure(`${PREFIX}${name}`, { start, end, detail })
}

/**
 * The recorder a run is measured with.
 *
 * A span is closed through a handle because the bytes of a read arrive over time
 * and the waits around them are known only to the code holding the stream.
 * Closing twice is allowed, so a `finally` may close what a success already did.
 */
export function createProfile(options: ProfileOptions = {}): Profile {
  const writeSpan = options.log ?? true
  const publish = options.publish ?? true
  /** What this recorder measured, which is what it answers with. */
  const kept: Span[] = []
  // Where this recorder's spans ran, which the trace draws as its own track. A
  // worker has a scope of its own and a page does not, so the realm decides it
  // rather than a caller: a worker's spans travel to the page as data, and nothing
  // at the call site knows which side of the boundary it is on.
  const realm: SpanThread =
    typeof (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope ===
    'undefined'
      ? 'main'
      : 'worker'
  // Spans measured on another thread keep their own clock, and the page's timeline
  // cannot hold a time before its own origin, so they are kept beside it as values.
  const adopted: Span[] = []

  function begin(
    name: StageName,
    labels: SpanLabels,
    context?: SpanContext
  ): SpanHandle {
    const startedAt = performance.now()
    const trace = context?.trace ?? ''
    let bytes = 0
    let sentBytes = 0
    let waitOnProducerMs = 0
    let waitOnConsumerMs = 0
    let closed = false
    return {
      move(moved) {
        if (moved > 0) bytes += moved
      },
      sent(sent) {
        if (sent > 0) sentBytes += sent
      },
      waitedOnProducer(ms) {
        if (ms > 0) waitOnProducerMs += ms
      },
      waitedOnConsumer(ms) {
        if (ms > 0) waitOnConsumerMs += ms
      },
      end() {
        if (closed) return
        closed = true
        const endedAt = performance.now()
        const detail: Detail = {
          trace,
          thread: realm,
          bytes,
          sentBytes,
          waitOnProducerMs,
          waitOnConsumerMs,
          labels
        }
        if (publish) measure(name, startedAt, endedAt, detail)
        kept.push({
          name,
          trace,
          thread: realm,
          startedAt: performance.timeOrigin + startedAt,
          endedAt: performance.timeOrigin + endedAt,
          bytes,
          sentBytes,
          waitOnProducerMs,
          waitOnConsumerMs,
          labels
        })
        if (writeSpan)
          log.debug('{stage} took {seconds}s for {bytes} bytes', {
            stage: name,
            seconds: ((endedAt - startedAt) / 1000).toFixed(3),
            bytes
          })
      }
    }
  }

  return {
    begin,
    record(measured, thread = 'worker') {
      for (const span of measured)
        adopted.push({ ...span, thread, labels: { ...span.labels } })
    },
    spans: () => [...kept, ...adopted],
    // Measurements are the only thing this recorder writes, and a page has one
    // report at a time, so clearing them all is clearing this run's.
    reset: () => {
      performance.clearMeasures()
      kept.length = 0
      adopted.length = 0
    }
  }
}

/** Every measurement on this page, as spans on the wall clock. */
export function spans(): readonly Span[] {
  const origin = performance.timeOrigin
  return performance
    .getEntriesByType('measure')
    .filter((entry) => entry.name.startsWith(PREFIX))
    .map((entry) => {
      const detail = (entry as PerformanceMeasure).detail as Detail
      return {
        name: entry.name.slice(PREFIX.length) as StageName,
        trace: detail.trace,
        thread: detail.thread,
        startedAt: origin + entry.startTime,
        endedAt: origin + entry.startTime + entry.duration,
        bytes: detail.bytes,
        sentBytes: detail.sentBytes,
        waitOnProducerMs: detail.waitOnProducerMs,
        waitOnConsumerMs: detail.waitOnConsumerMs,
        labels: detail.labels
      }
    })
}

/**
 * The meter a seam holds when nobody asked for a measurement.
 *
 * It is a value rather than a null check at every call site, so the code that
 * measures reads the same whether or not the profile is collecting, and the
 * work of a disabled profile is the body it wraps.
 */
const nothing: SpanHandle = {
  move() {},
  sent() {},
  waitedOnProducer() {},
  waitedOnConsumer() {},
  end() {}
}

export const absentProfile: Meter = {
  begin: () => nothing,
  record() {}
}
