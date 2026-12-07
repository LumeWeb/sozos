/** The hand-off between the main thread and the worker, as the run sees it. */
import { expect, it } from 'vitest'
import { createProfile } from '@sozos/performance'
import { delay } from '@sozos/contracts'
import { ownSource } from '../owned-source'

function source(chunks: number[][]) {
  let index = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      await delay(20)
      const chunk = chunks[index++]
      if (!chunk) {
        controller.close()
        return
      }
      controller.enqueue(new Uint8Array(chunk))
    }
  })
}

it('records each hand-off with the bytes it took and the wait for them', async () => {
  const profile = createProfile({ log: false })
  const owned = ownSource(
    source([[1, 2], [3]]),
    new AbortController().signal,
    profile,
    'file-id'
  )
  const reader = owned.stream.getReader()
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a stream hands out bytes in order
    const part = await reader.read()
    if (part.done) break
  }
  const spans = profile.spans().filter((span) => span.name === 'slab-handoff')
  expect(spans.map((span) => span.bytes)).toEqual([2, 1])
  expect(spans.every((span) => span.trace === 'file-id')).toBe(true)
  // The fake waits twenty milliseconds per chunk, so each span waited a real
  // fraction of that. The bound is loose because a timer may fire early by a tick.
  expect(spans.every((span) => span.endedAt - span.startedAt >= 15)).toBe(true)
})
