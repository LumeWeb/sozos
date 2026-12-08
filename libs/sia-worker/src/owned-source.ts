import { STAGE, type Meter } from '@sozos/contracts'

/**
 * How much waiting a stream must do before the hand-off is worth a span.
 *
 * A pull is a hand-off, and a copy of any size makes tens of thousands of them, so
 * a span per pull grows the report with the chunks copied rather than with what the
 * run did. Gating a single pull cannot tell the two apart either: the wait is the
 * page's stream delivering a slab, which on a remote source is the provider's
 * latency, so every slab of a slow file would clear any per-pull threshold and
 * bring the growth back.
 *
 * The waits are summed over the stream instead, and a stream that spent this long
 * waiting states it as one span. The number answers what the hand-off cost; why it
 * cost that is the page's read span, which measures the same wait from its side.
 */
export const HANDOFF_REPORT_MS = 100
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
  /** Waiting this stream did, which one span states once it is worth stating. */
  let waitedMs = 0
  let reported = false
  const report = (): void => {
    if (reported || waitedMs < HANDOFF_REPORT_MS) return
    reported = true
    const summary = meter?.begin(
      STAGE.slabHandoff,
      {},
      trace ? { trace } : undefined
    )
    // The bytes are already the file's elsewhere, so this states the wait it
    // stands for and nothing it would double.
    summary?.waitedOnProducer(waitedMs)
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
        // latency worth stating is worth stating even when the copy stopped.
        report()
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
        // The one clock the spans are measured on: a wall clock can step or be
        // coarsened, and this wait is added to what the stream reports.
        const askedAt = performance.now()
        let carried = false
        pending = reader.read()
        try {
          const part = await pending
          if (stopped) return
          if (part.done) {
            release()
            report()
            value.close()
          } else {
            value.enqueue(part.value)
            carried = true
          }
        } catch (error) {
          value.error(error)
          await settle(error).catch(() => {})
        } finally {
          // A pull that found the end carried nothing, so it waited for no bytes.
          if (carried) waitedMs += performance.now() - askedAt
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
