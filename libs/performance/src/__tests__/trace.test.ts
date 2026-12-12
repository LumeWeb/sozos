import { STAGE } from '@sozos/contracts'
import { expect, it } from 'vitest'
import type { Span } from '@sozos/contracts'
import { traceFor } from '../trace'

function span(over: Partial<Span> & Pick<Span, 'name'>): Span {
  return {
    trace: 'a-file',
    thread: 'main',
    startedAt: 1_000.5,
    endedAt: 1_002.25,
    bytes: 300,
    sentBytes: 0,
    waitOnProducerMs: 0,
    waitOnConsumerMs: 0,
    labels: {},
    ...over
  }
}

it('states an interval as one event with both ends in microseconds', () => {
  const { traceEvents } = traceFor([span({ name: STAGE.commit })])
  expect(traceEvents.find((event) => event.ph === 'X')).toEqual({
    name: STAGE.commit,
    cat: 'sozos',
    ph: 'X',
    // The run's first moment is the origin of the file, so one span starts at zero.
    ts: 0,
    dur: 1_750,
    pid: 1,
    tid: 1,
    args: {
      trace: 'a-file',
      bytes: 300,
      sentBytes: 0,
      waitOnProducerMs: 0,
      waitOnConsumerMs: 0
    }
  })
})

it('draws the page and the worker on tracks of their own, each named', () => {
  const { traceEvents } = traceFor([
    span({ name: STAGE.file }),
    span({ name: STAGE.slabHandoff, thread: 'worker' })
  ])
  const page = traceEvents.find((event) => event.name === STAGE.file)!
  const worker = traceEvents.find((event) => event.name === STAGE.slabHandoff)!
  expect(page.tid).not.toBe(worker.tid)
  expect(traceEvents).toContainEqual(
    expect.objectContaining({
      name: 'thread_name',
      ph: 'M',
      tid: worker.tid,
      args: { name: 'storage worker' }
    })
  )
})

it('carries the payload of a span so a reader can see what moved', () => {
  const { traceEvents } = traceFor([
    span({ name: STAGE.commit, bytes: 4_096, labels: { retries: 2 } })
  ])
  expect(traceEvents.at(-1)?.args).toMatchObject({ bytes: 4_096, retries: 2 })
})

it('states every event from the run’s first moment, on either track', () => {
  const { traceEvents } = traceFor([
    // Both are wall-clock spans, and one was measured behind the worker.
    span({
      name: STAGE.file,
      startedAt: 1_750_000_000_000,
      endedAt: 1_750_000_000_050
    }),
    span({
      name: STAGE.commit,
      thread: 'worker',
      startedAt: 1_750_000_000_020,
      endedAt: 1_750_000_000_040
    })
  ])
  const page = traceEvents.find((event) => event.name === STAGE.file)!
  const worker = traceEvents.find((event) => event.name === STAGE.commit)!
  // The file begins at zero, so a viewer draws a fifty-millisecond run and the
  // worker's commit sits where it ran inside it.
  expect(page.ts).toBe(0)
  expect(worker.ts).toBe(20_000)
  expect(worker.dur).toBe(20_000)
  expect(page.tid).not.toBe(worker.tid)
})

it('builds a trace of a large run without exceeding what a call may carry', () => {
  // Spreading a run's spans into one call is bounded by the engine's argument
  // limit, which a large file tree passes.
  const spans = Array.from({ length: 200_000 }, (_, index) =>
    span({
      name: STAGE.commit,
      startedAt: 1_000_000 + index,
      endedAt: 1_000_001 + index
    })
  )
  const { traceEvents } = traceFor(spans)
  const stated = traceEvents.filter((event) => event.ph === 'X')
  expect(stated).toHaveLength(200_000)
  expect(stated[0]!.ts).toBe(0)
  expect(stated.at(-1)!.ts).toBe(199_999_000)
})
