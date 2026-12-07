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
    waitOnProducerMs: 0,
    waitOnConsumerMs: 0,
    labels: {},
    ...over
  }
}

it('states an interval as one event with both ends in microseconds', () => {
  const { traceEvents } = traceFor([span({ name: 'commit' })])
  expect(traceEvents.find((event) => event.ph === 'X')).toEqual({
    name: 'commit',
    cat: 'sozos',
    ph: 'X',
    ts: 1_000_500,
    dur: 1_750,
    pid: 1,
    tid: 1,
    args: {
      trace: 'a-file',
      bytes: 300,
      waitOnProducerMs: 0,
      waitOnConsumerMs: 0
    }
  })
})

it('draws the page and the worker on tracks of their own, each named', () => {
  const { traceEvents } = traceFor([
    span({ name: 'file' }),
    span({ name: 'slab-handoff', thread: 'worker' })
  ])
  const page = traceEvents.find((event) => event.name === 'file')!
  const worker = traceEvents.find((event) => event.name === 'slab-handoff')!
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
    span({ name: 'commit', bytes: 4_096, labels: { retries: 2 } })
  ])
  expect(traceEvents.at(-1)?.args).toMatchObject({ bytes: 4_096, retries: 2 })
})
