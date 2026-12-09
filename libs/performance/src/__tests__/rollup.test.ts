import { STAGE } from '@sozos/contracts'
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
    sentBytes: 0,
    waitOnProducerMs: 0,
    waitOnConsumerMs: 0,
    labels: {},
    ...over
  }
}

it('states the wall time a stage held, and the time it spent holding it', () => {
  // Both spans cover the same first second, so the stage held the run for the
  // second it took, while its rails spent three seconds in it between them.
  const [row] = rollupSpans([
    span({ name: STAGE.commit, endedAt: 2000, bytes: 2000 }),
    span({
      name: STAGE.commit,
      endedAt: 1000,
      bytes: 1000,
      labels: { retries: 2 }
    })
  ])
  expect(row).toMatchObject({
    name: STAGE.commit,
    spans: 2,
    bytes: 3000,
    seconds: 2,
    railSeconds: 3,
    bytesPerSecond: 1500,
    retries: 2
  })
})

it('counts two rails running together as the one interval they took', () => {
  const [row] = rollupSpans([
    span({ name: STAGE.providerDrain, endedAt: 10_000, bytes: 4000 }),
    span({ name: STAGE.providerDrain, endedAt: 10_000, bytes: 4000 })
  ])
  expect({ seconds: row?.seconds, railSeconds: row?.railSeconds }).toEqual({
    seconds: 10,
    railSeconds: 20
  })
  // The rate is what the stage delivered in the time it held, not per rail.
  expect(row?.bytesPerSecond).toBe(800)
})

it('adds spans that do not touch, and joins the ones that overlap', () => {
  const [row] = rollupSpans([
    span({ name: STAGE.file, startedAt: 0, endedAt: 3000 }),
    span({ name: STAGE.file, startedAt: 2000, endedAt: 5000 }),
    span({ name: STAGE.file, startedAt: 9000, endedAt: 10_000 })
  ])
  expect(row?.seconds).toBe(6)
  expect(row?.railSeconds).toBe(7)
})

it('states what a stage sent, which is not what it carried', () => {
  const [row] = rollupSpans([
    span({ name: STAGE.commit, endedAt: 1000, bytes: 1000, sentBytes: 3000 }),
    span({
      name: STAGE.commit,
      startedAt: 1000,
      endedAt: 2000,
      bytes: 0,
      sentBytes: 2000
    })
  ])
  expect(row?.bytes).toBe(1000)
  expect(row?.sentBytes).toBe(5000)
})

it('states the best rate the stage reached, across the rails it ran on', () => {
  // One span alone sets the ceiling, so a stage whose best ever moment is below its
  // own best is waiting inside itself rather than being held by its width.
  const alone = [
    span({ name: STAGE.providerDrain, endedAt: 1000, bytes: 1000 }),
    span({
      name: STAGE.providerDrain,
      startedAt: 1000,
      endedAt: 4000,
      bytes: 3000
    })
  ]
  expect(bestRate(alone, 'provider-drain')).toBe(1000)

  // Two rails at once moved both streams, so the ceiling is what the stage
  // delivered in that moment and not the best either rail did alone.
  const together = [
    span({ name: STAGE.providerDrain, endedAt: 2000, bytes: 1000 }),
    span({ name: STAGE.providerDrain, endedAt: 2000, bytes: 3000 })
  ]
  // 500/s and 1500/s in flight at once, so the stage's own best is 2000/s.
  expect(bestRate(together, 'provider-drain')).toBe(2000)
})
