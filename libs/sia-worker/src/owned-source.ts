import { STAGE, type Meter } from '@sozos/contracts'

/**
 * How long a hand-off may take before it is worth a span.
 *
 * Every pull is a hand-off, and a copy of any size makes tens of thousands of
 * them, so a span per pull makes the report grow with the bytes copied rather
 * than with what went wrong. A pull that arrives promptly is the pipe working;
 * one that waited this long is the main thread stalling the stream, which is what
 * the trace is for. The threshold is one frame at 100 Hz, so a wait it drops is
 * one a person would not have seen.
 */
export const HANDOFF_STALL_MS = 10

/**
 * How much hand-off waiting a stream may drop before it is worth one summary.
 *
 * A hand-off under the stall threshold is not an event, but a main thread that is
 * a few milliseconds late on every pull holds a large copy for minutes, and a
 * report that kept nothing would call that run fine. The dropped waits are summed
 * and, once they add up to this much, stated as one span on the stream so the
 * artifact stays bounded by files rather than by chunks.
 */
export const HANDOFF_SUMMARY_MS = 100
/** A receiver's transferred-stream cancel ACK can precede the original producer's cancellation.
 * Keep the sender's reader until its read and cancellation promises settle.
 */
export function ownSource(
  data: ReadableStream<Uint8Array>,
  abandoned: AbortSignal,
  meter?: Meter,
  trace?: string
) {
  const reader = data.getReader()
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | undefined
  /** Waiting this stream did not keep a span for, which a summary may state. */
  let droppedWaitsMs = 0
  let summarised = false
  const summarise = (): void => {
    if (summarised || droppedWaitsMs < HANDOFF_SUMMARY_MS) return
    summarised = true
    const summary = meter?.begin(
      STAGE.slabHandoff,
      {},
      trace ? { trace } : undefined
    )
    // The bytes are already the file's elsewhere, so a summary states the wait it
    // stands for and nothing it would double.
    summary?.waitedOnProducer(droppedWaitsMs)
    summary?.end()
  }
  let settlement: Promise<void> | undefined
  let stopped = false
  let released = false
  let controller: ReadableStreamDefaultController<Uint8Array>
  const release = () => {
    if (released) return
    released = true
    abandoned.removeEventListener('abort', abort)
    reader.releaseLock()
  }
  const settle = (reason: unknown): Promise<void> => {
    if (released) return Promise.resolve()
    stopped = true
    // Publish settlement before user cancellation can synchronously reenter through abandonment.
    settlement ??= Promise.resolve().then(async () => {
      controller.error(reason)
      try {
        await reader.cancel(reason)
      } finally {
        await pending?.catch(() => {})
        release()
        // A cancelled stream still waited for what it read, and a run with a
        // latency it dropped is worth stating once even when the copy stopped.
        summarise()
      }
    })
    return settlement
  }
  const abort = () => {
    void settle(abandoned.reason).catch(() => {})
  }
  const stream = new ReadableStream<Uint8Array>(
    {
      start(value) {
        controller = value
      },
      async pull(value) {
        if (stopped) return
        // One span per hand-off: how long this side waited for the next buffer,
        // and the bytes it took. A stall here is the main thread's to explain.
        // One clock with the span's own interval: a wall clock can step or be
        // coarsened, which would decide the gate on a different ruler.
        const askedAt = performance.now()
        const handoff = meter?.begin(
          STAGE.slabHandoff,
          {},
          trace ? { trace } : undefined
        )
        let carried = false
        pending = reader.read()
        try {
          const part = await pending
          if (stopped) return
          if (part.done) {
            release()
            summarise()
            value.close()
          } else {
            handoff?.move(part.value.byteLength)
            value.enqueue(part.value)
            carried = true
          }
        } catch (error) {
          value.error(error)
          await settle(error).catch(() => {})
        } finally {
          // A pull that found the end carried nothing, and a zero-byte hand-off
          // in the report would move the percentiles without saying anything. The
          // rest of the pulls are dropped unless they stalled: see
          // HANDOFF_STALL_MS.
          const waited = performance.now() - askedAt
          if (carried) {
            if (waited >= HANDOFF_STALL_MS) {
              // The wait is for the producer to hand a buffer over, so it is a
              // producer wait.
              handoff?.waitedOnProducer(waited)
              handoff?.end()
            } else droppedWaitsMs += waited
          }
        }
      },
      cancel: settle
    },
    { highWaterMark: 0 }
  )
  abandoned.addEventListener('abort', abort, { once: true })
  if (abandoned.aborted) abort()
  return { stream, settle }
}
