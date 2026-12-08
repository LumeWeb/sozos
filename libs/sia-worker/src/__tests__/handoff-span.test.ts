/** The hand-off between the main thread and the worker, as the run sees it. */
import { expect, it } from 'vitest'
import { createProfile } from '@sozos/performance'
import { delay, STAGE } from '@sozos/contracts'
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

function promptSource(chunks: number[][]) {
  let index = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[index++]
      if (!chunk) {
        controller.close()
        return
      }
      controller.enqueue(new Uint8Array(chunk))
    }
  })
}

it('keeps no span for a hand-off that arrived without waiting', async () => {
  const profile = createProfile({ log: false })
  const owned = ownSource(
    promptSource([[1, 2], [3], [4]]),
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
  const spans = profile
    .spans()
    .filter((span) => span.name === STAGE.slabHandoff)
  expect(spans).toEqual([])
})

it('states what one stream waited, once, when it waited long enough', async () => {
  const profile = createProfile({ log: false })
  const slowRemote = source(
    Array.from({ length: 40 }, (_, index) => [index + 1])
  )
  const owned = ownSource(
    slowRemote,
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
  const spans = profile
    .spans()
    .filter((span) => span.name === STAGE.slabHandoff)
  // Forty slabs of twenty milliseconds are forty spans under a per-pull threshold,
  // and a remote file would keep one per slab however slow it was. The stream
  // states the wait it spent once, and the bytes it carried are already the file's.
  expect(spans).toHaveLength(1)
  expect(spans[0]?.bytes).toBe(0)
  expect(spans[0]?.waitOnProducerMs).toBeGreaterThanOrEqual(100)
})

it('sums waits that never reach the report threshold on their own', async () => {
  const profile = createProfile({ log: false })
  let pulled = 0
  const slowButShort = new ReadableStream<Uint8Array>({
    async pull(controller) {
      // Under the stall threshold on every pull, so no single one is an event.
      await delay(4)
      if (pulled > 60) {
        controller.close()
        return
      }
      pulled += 1
      controller.enqueue(new Uint8Array([1]))
    }
  })
  const owned = ownSource(
    slowButShort,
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
  const stated = profile
    .spans()
    .filter((span) => span.name === STAGE.slabHandoff && span.bytes === 0)
  // Sixty pulls of a few milliseconds each held the stream for far longer than
  // one frame, and a report that kept nothing would say the hand-off was free.
  expect(stated).toHaveLength(1)
  expect(stated[0]?.waitOnProducerMs).toBeGreaterThanOrEqual(100)
})

it('states a stream’s waiting on the file the hand-off belongs to', async () => {
  const profile = createProfile({ log: false })
  const owned = ownSource(
    source(Array.from({ length: 40 }, (_, index) => [index + 1])),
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
  const spans = profile
    .spans()
    .filter((span) => span.name === STAGE.slabHandoff)
  expect(spans).toHaveLength(1)
  expect(spans[0]?.trace).toBe('file-id')
  // Forty pulls of twenty milliseconds leave the threshold far behind even where a
  // timer fires early, so the file says what its hand-off cost without a span per
  // slab.
  expect(spans[0]?.waitOnProducerMs).toBeGreaterThanOrEqual(100)
})
