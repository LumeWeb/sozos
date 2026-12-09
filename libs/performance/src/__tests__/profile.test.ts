import { STAGE } from '@sozos/contracts'
import { afterEach, expect, it } from 'vitest'
import type { Span } from '@sozos/contracts'
import { absentProfile, createProfile, spans } from '../profile'

/** Every test starts on an empty timeline, so one run cannot answer for another. */
afterEach(() => performance.clearMeasures())

function epochSpan(over: Partial<Span> & Pick<Span, 'name'>): Span {
  return {
    trace: 'a-file',
    thread: 'worker',
    startedAt: 1_000,
    endedAt: 2_000,
    bytes: 500,
    sentBytes: 0,
    waitOnProducerMs: 0,
    waitOnConsumerMs: 0,
    labels: {},
    ...over
  }
}

it('closes a span into the page timeline under a name a profiler shows', () => {
  const profile = createProfile({ log: false })
  const handle = profile.begin('commit', { indexer: 'fixture.invalid' })
  handle.move(512)
  handle.end()
  const entry = performance
    .getEntriesByType('measure')
    .find((measure) => measure.name === 'sozos:commit') as PerformanceMeasure
  expect(entry.duration).toBeGreaterThanOrEqual(0)
  expect(entry.detail).toMatchObject({
    trace: '',
    thread: 'main',
    bytes: 512,
    labels: { indexer: 'fixture.invalid' }
  })
})

it('reads a span back with both waits, so a slow producer is told apart from a slow consumer', () => {
  const profile = createProfile({ log: false })
  const handle = profile.begin('provider-drain', {}, { trace: 'a-file' })
  handle.waitedOnProducer(30)
  handle.waitedOnConsumer(10)
  handle.move(100)
  handle.end()
  const [span] = spans().filter((one) => one.name === STAGE.providerDrain)
  expect(span).toMatchObject({
    trace: 'a-file',
    thread: 'main',
    bytes: 100,
    waitOnProducerMs: 30,
    waitOnConsumerMs: 10
  })
  expect(span!.endedAt).toBeGreaterThanOrEqual(span!.startedAt)
})

it('keeps a span measured in a worker with its own clock, on the worker track', () => {
  const profile = createProfile({ log: false })
  profile.record(
    [epochSpan({ name: STAGE.slabAssemble, startedAt: 1_000, endedAt: 2_000 })],
    'worker'
  )
  expect(profile.spans()).toEqual([
    epochSpan({ name: STAGE.slabAssemble, thread: 'worker' })
  ])
})

it('keeps the spans of another thread out of the page timeline it cannot be placed on', () => {
  const profile = createProfile({ log: false })
  // A time before this page existed, which its timeline cannot hold.
  profile.record([epochSpan({ name: STAGE.commit, startedAt: 1, endedAt: 2 })])
  expect(performance.getEntriesByType('measure')).toEqual([])
  expect(profile.spans().map((span) => span.name)).toEqual(['commit'])
})

it('closes a span once when a body closes what a finally closes', () => {
  const profile = createProfile({ log: false })
  const handle = profile.begin('commit', {})
  handle.end()
  handle.end()
  expect(spans().filter((span) => span.name === STAGE.commit)).toHaveLength(1)
})

it('reads back only the measurements of a run, not another producer of user timing', () => {
  const profile = createProfile({ log: false })
  performance.measure('someone-else', { start: 0, end: 1 })
  profile.begin('commit', {}).end()
  expect(spans().map((span) => span.name)).toEqual(['commit'])
})

it('clears the timeline so a second run is measured alone', () => {
  const profile = createProfile({ log: false })
  profile.begin('commit', {}).end()
  profile.reset()
  expect(spans()).toEqual([])
})

it('runs the body and keeps nothing when nobody asked for a measurement', () => {
  absentProfile.begin('commit', {}).move(10)
  absentProfile.begin('commit', {}).end()
  absentProfile.record([epochSpan({ name: STAGE.commit })])
  expect(spans()).toEqual([])
})

it('answers with the spans it measured, not with another recorder’s', () => {
  const first = createProfile({ log: false })
  const second = createProfile({ log: false })
  first.begin('commit', {}).end()
  second.begin('slab-assemble', {}).end()
  expect(first.spans().map((span) => span.name)).toEqual(['commit'])
  expect(second.spans().map((span) => span.name)).toEqual(['slab-assemble'])
})

it('answers a second run of the same recorder with what that run measured', () => {
  const profile = createProfile({ log: false })
  profile.begin('commit', {}).end()
  profile.reset()
  profile.begin('slab-handoff', {}).end()
  expect(profile.spans().map((span) => span.name)).toEqual(['slab-handoff'])
})

it('records what it measured without publishing it where nothing will read it', () => {
  // A worker's timeline is its own, and its spans travel as data, so publishing
  // them would grow a store no reader of the run can reach.
  const profile = createProfile({ log: false, publish: false })
  const handoff = profile.begin('slab-handoff', {})
  handoff.move(4)
  handoff.end()
  expect(performance.getEntriesByType('measure')).toEqual([])
  expect(profile.spans().map((span) => [span.name, span.bytes])).toEqual([
    ['slab-handoff', 4]
  ])
})

it('states the thread its spans ran on, in both records of the span', () => {
  // A worker's spans ran on the worker's thread. What the page does with them
  // afterwards is the page's record, not this one's.
  ;(
    globalThis as unknown as { WorkerGlobalScope?: unknown }
  ).WorkerGlobalScope = function WorkerGlobalScope() {}
  try {
    const profile = createProfile({ log: false })
    const commit = profile.begin('commit', {})
    commit.move(1)
    commit.end()
    // The recorder answers with what it kept, and a reader of the timeline answers
    // from the measurement's payload, so both must name the same thread.
    expect(profile.spans().map((span) => span.thread)).toEqual(['worker'])
    expect(spans().map((span) => span.thread)).toEqual(['worker'])
  } finally {
    delete (globalThis as unknown as { WorkerGlobalScope?: unknown })
      .WorkerGlobalScope
    performance.clearMeasures()
  }
})
