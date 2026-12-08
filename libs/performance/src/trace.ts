import type { Span, TraceDocument, TraceEvent } from '@sozos/contracts'

/** One track per thread, small numbers because a profiler merges wide ones. */
const TIDS = { main: 1, worker: 2 } as const

const PID = 1

/**
 * The run as the trace format a browser profiler and Perfetto both read.
 *
 * Each span is one `X` event, which carries both ends of an interval, and the
 * metadata events name the process and the two tracks so a reader sees a page
 * track and a worker track rather than numbers.
 *
 * Every event is stated from the run's first moment, because the spans did not
 * all come from one clock: a measurement posted from another thread arrives with
 * its own, and a file that mixed the two would describe a run decades long.
 */
export function traceFor(spans: readonly Span[]): TraceDocument {
  // Reduced rather than spread, because a run of many files has more spans than
  // one call may carry as arguments.
  const base = spans.reduce(
    (earliest, span) => Math.min(earliest, span.startedAt),
    Number.POSITIVE_INFINITY
  )
  const origin = Number.isFinite(base) ? base : 0
  const events: TraceEvent[] = [
    {
      name: 'process_name',
      cat: 'sozos',
      ph: 'M',
      ts: 0,
      pid: PID,
      tid: TIDS.main,
      args: { name: 'sozos copy' }
    },
    {
      name: 'thread_name',
      cat: 'sozos',
      ph: 'M',
      ts: 0,
      pid: PID,
      tid: TIDS.main,
      args: { name: 'page' }
    },
    {
      name: 'thread_name',
      cat: 'sozos',
      ph: 'M',
      ts: 0,
      pid: PID,
      tid: TIDS.worker,
      args: { name: 'storage worker' }
    }
  ]
  for (const span of spans)
    events.push({
      name: span.name,
      cat: 'sozos',
      ph: 'X',
      ts: Math.round((span.startedAt - origin) * 1000),
      dur: Math.round((span.endedAt - span.startedAt) * 1000),
      pid: PID,
      tid: TIDS[span.thread],
      args: {
        trace: span.trace,
        bytes: span.bytes,
        sentBytes: span.sentBytes,
        waitOnProducerMs: span.waitOnProducerMs,
        waitOnConsumerMs: span.waitOnConsumerMs,
        ...span.labels
      }
    })
  return { traceEvents: events }
}
