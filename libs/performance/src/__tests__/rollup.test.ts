import { expect, it } from 'vitest'
import type { Span } from '@sozos/contracts'
import { bestRate, rollupSpans } from '../rollup'

function span(over: Partial<Span> & Pick<Span, 'name'>): Span {
  return {
    trace: 't',
    thread: 'main',
    startedAt: 0,
    endedAt: 1000,
    bytes: 1000,
    waitOnProducerMs: 0,
    waitOnConsumerMs: 0,
    labels: {},
    ...over
  }
}

it('sums a stage across its spans and states the rate over that time', () => {
  const [row] = rollupSpans([
    span({ name: 'commit', endedAt: 2000, bytes: 2000 }),
    span({ name: 'commit', endedAt: 1000, bytes: 1000, labels: { retries: 2 } })
  ])
  expect(row).toMatchObject({
    name: 'commit',
    spans: 2,
    bytes: 3000,
    seconds: 3,
    bytesPerSecond: 1000,
    retries: 2
  })
})

it('states the best rate one span reached, which is the ceiling of the stage', () => {
  const spans = [
    span({ name: 'provider-drain', endedAt: 1000, bytes: 1000 }),
    span({ name: 'provider-drain', endedAt: 4000, bytes: 4000 })
  ]
  expect(bestRate(spans, 'provider-drain')).toBe(1000)
})
