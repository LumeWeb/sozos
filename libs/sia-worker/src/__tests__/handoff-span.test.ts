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

it('keeps the one hand-off that stalled, and states the wait it cost', async () => {
  const profile = createProfile({ log: false })
  let pulled = 0
  const stalling = new ReadableStream<Uint8Array>({
    async pull(controller) {
      pulled += 1
      if (pulled === 2) await delay(40)
      if (pulled > 2) {
        controller.close()
        return
      }
      controller.enqueue(new Uint8Array([1]))
    }
  })
  const owned = ownSource(
    stalling,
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
  expect(spans[0]?.bytes).toBe(1)
  // The wait was for the producer to hand a buffer over, so it is a producer
  // wait, and it cannot be longer than the interval the span measured.
  expect(spans[0]?.waitOnProducerMs).toBeGreaterThanOrEqual(30)
  expect(spans[0]!.waitOnProducerMs).toBeLessThanOrEqual(
    spans[0]!.endedAt - spans[0]!.startedAt
  )
  expect(spans[0]?.waitOnConsumerMs).toBe(0)
})

it('keeps one summary for waits that never reach the stall threshold', async () => {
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
  const spans = profile
    .spans()
    .filter((span) => span.name === STAGE.slabHandoff)
  // Sixty pulls of a few milliseconds each held the stream for far longer than
  // one frame, and a report that kept nothing would say the main thread was fine.
  expect(spans).toHaveLength(1)
  expect(spans[0]?.bytes).toBe(0)
  expect(spans[0]?.waitOnProducerMs).toBeGreaterThanOrEqual(100)
})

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
