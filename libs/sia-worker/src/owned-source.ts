import { STAGE, type Meter } from '@sozos/contracts'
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
          // in the report would move the percentiles without saying anything.
          if (carried) handoff?.end()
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
