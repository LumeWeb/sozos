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
 */
export function traceFor(spans: readonly Span[]): TraceDocument {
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
      ts: Math.round(span.startedAt * 1000),
      dur: Math.round((span.endedAt - span.startedAt) * 1000),
      pid: PID,
      tid: TIDS[span.thread],
      args: {
        trace: span.trace,
        bytes: span.bytes,
        waitOnProducerMs: span.waitOnProducerMs,
        waitOnConsumerMs: span.waitOnConsumerMs,
        ...span.labels
      }
    })
  return { traceEvents: events }
}
