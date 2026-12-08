import { expect, it } from 'vitest'
import type { Span } from '@sozos/contracts'
import { buildReport, runFiles } from '../report'

const environment = {
  cores: 8,
  memory: 'unreported' as const,
  saveData: false,
  visible: true
}
const provider = { adapter: 'dropbox', host: 'fixture.invalid' }
const destination = { indexer: 'fixture.invalid' }
const device = { rails: 2, uploadSlabs: 1 }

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

function report(spans: Span[]) {
  return buildReport({
    run: { files: 1, bytes: 10_000, seconds: 100 },
    environment,
    spans,
    provider,
    destination,
    device
  })
}

it('names the stage that held the run, and never the run itself', () => {
  const built = report([
    span({ name: 'file', endedAt: 100_000 }),
    span({ name: 'provider-drain', endedAt: 10_000, bytes: 10_000 }),
    span({ name: 'commit', startedAt: 10_000, endedAt: 90_000, bytes: 10_000 })
  ])
  expect(built.verdict.limiter).toBe('commit')
  expect(built.verdict.share).toBeCloseTo(0.8, 5)
  expect(built.verdict.explains[0]).toMatch(/commit held 80% of the run/)
})

it('names a second stage when the two are within a tenth of each other', () => {
  const built = report([
    span({ name: 'provider-drain', endedAt: 50_000, bytes: 10_000 }),
    span({ name: 'commit', startedAt: 50_000, endedAt: 100_000, bytes: 10_000 })
  ])
  expect(built.verdict.limiter).toBe('provider-drain')
  expect(built.verdict.alsoHeld).toBe('commit')
})

it('says a stage is saturated when it runs at its own best, and not when it waits', () => {
  const even = report([
    span({ name: 'commit', startedAt: 0, endedAt: 50_000, bytes: 10_000 }),
    span({ name: 'commit', startedAt: 50_000, endedAt: 100_000, bytes: 10_000 })
  ])
  expect(even.verdict.saturated).toBe(true)
  expect(even.verdict.explains.join(' ')).toMatch(/reached its own best rate/)

  const waiting = report([
    span({
      name: 'commit',
      endedAt: 100_000,
      bytes: 1000,
      waitOnConsumerMs: 5000
    }),
    span({ name: 'commit', startedAt: 100_000, endedAt: 110_000, bytes: 1000 })
  ])
  // One span ran at a tenth of the other, so the stage is not at its own best.
  expect(waiting.verdict.saturated).toBe(false)
  expect(waiting.verdict.explains.join(' ')).toMatch(
    /waiting for its own consumer/
  )
})

it('says when the run was measured in a background tab', () => {
  const visible = report([span({ name: 'commit', endedAt: 100_000 })])
  expect(visible.verdict.explains.join(' ')).not.toMatch(/background tab/)

  const hidden = buildReport({
    run: { files: 1, bytes: 10_000, seconds: 100 },
    environment: { ...environment, visible: false },
    spans: [span({ name: 'commit', endedAt: 100_000 })],
    provider,
    destination,
    device
  })
  expect(hidden.verdict.explains.join(' ')).toMatch(
    /measured in a background tab, which the browser slows/
  )
})

it('says a hidden tab held a run that measured nothing below it', () => {
  const built = buildReport({
    run: { files: 1, bytes: 10_000, seconds: 100 },
    environment: { ...environment, visible: false },
    // A throttled run can measure no stage below itself, and the reason it read
    // slowly is still the one the report knows.
    spans: [span({ name: 'file' })],
    provider,
    destination,
    device
  })
  expect(built.verdict.explains.join(' ')).toMatch(
    /measured in a background tab, which the browser slows/
  )
})

it('states the rate of the run from its bytes and its seconds', () => {
  expect(report([span({ name: 'file' })]).run.bytesPerSecond).toBe(100)
})

it('states that a stage without bytes has no rate to sit below', () => {
  const built = report([
    span({ name: 'provider-headers', endedAt: 100_000, bytes: 0 }),
    span({ name: 'provider-drain', endedAt: 20_000, bytes: 10_000 })
  ])
  expect(built.verdict.limiter).toBe('provider-headers')
  expect(built.verdict.ceilingBytesPerSecond).toBeUndefined()
  expect(built.verdict.saturated).toBe(false)
  const said = built.verdict.explains.join(' ')
  expect(said).toMatch(/held 100% of the run( |$)/)
  expect(said).toMatch(/no span of this stage moved bytes/)
  expect(said).not.toMatch(/\b0 B\/s/)
})

it('states that a stage moved bytes without a measurable rate', () => {
  const built = report([
    // The bytes arrive on a span the clock measured at zero length, so the stage
    // carries bytes while no span of it yields a rate.
    span({ name: 'commit', startedAt: 0, endedAt: 0, bytes: 5000 }),
    span({ name: 'commit', startedAt: 0, endedAt: 100_000, bytes: 0 })
  ])
  expect(built.verdict.limiter).toBe('commit')
  expect(built.verdict.ceilingBytesPerSecond).toBeUndefined()
  const said = built.verdict.explains.join(' ')
  expect(said).toMatch(/moved bytes but no span yielded a measurable rate/)
  expect(said).not.toMatch(/no span of this stage moved bytes/)
})

it('states a retried attempt without claiming the stage performed a read', () => {
  const read = report([
    span({
      name: 'provider-drain',
      endedAt: 100_000,
      bytes: 10_000,
      labels: { retries: 1 }
    })
  ])
  const said = read.verdict.explains.join(' ')
  expect(said).toMatch(/1 attempt was a retry in this stage/)
  // A commit performs no reads, so only a stage that reads may say it did.
  const commit = report([
    span({ name: 'commit', endedAt: 100_000, labels: { retries: 2 } })
  ])
  const stated = commit.verdict.explains.join(' ')
  expect(stated).toMatch(/2 attempts were retries in this stage/)
  expect(stated).not.toMatch(/read/)
})

it('counts a file once, whatever its read needed', () => {
  // A read that failed and was tried again opens a span per attempt under the same
  // trace, so counting spans would state more files and more bytes than moved.
  const { files, bytes } = runFiles([
    span({ name: 'file', trace: 'a-file', endedAt: 10_000, bytes: 400 }),
    span({ name: 'file', trace: 'a-file', endedAt: 20_000, bytes: 1000 }),
    span({ name: 'file', trace: 'b-file', endedAt: 30_000, bytes: 250 })
  ])
  expect({ files, bytes }).toEqual({ files: 2, bytes: 1250 })
})
