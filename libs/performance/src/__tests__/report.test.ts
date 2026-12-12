import { STAGE } from '@sozos/contracts'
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
    sentBytes: 0,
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
    span({ name: STAGE.file, endedAt: 100_000 }),
    span({ name: STAGE.providerDrain, endedAt: 10_000, bytes: 10_000 }),
    span({
      name: STAGE.commit,
      startedAt: 10_000,
      endedAt: 90_000,
      bytes: 10_000
    })
  ])
  expect(built.verdict.limiter).toBe('commit')
  expect(built.verdict.share).toBeCloseTo(0.8, 5)
  expect(built.verdict.explains[0]).toMatch(/commit held 80% of the run/)
})

it('states a stage’s share of the run from the time it held, not its rails', () => {
  // Two rails read for the whole run: the summed span time is twice the run, and a
  // share derived from it would claim more of the run than exists.
  const built = report([
    span({ name: STAGE.providerDrain, endedAt: 100_000, bytes: 4000 }),
    span({ name: STAGE.providerDrain, endedAt: 100_000, bytes: 4000 })
  ])
  expect(built.verdict.limiter).toBe('provider-drain')
  expect(built.verdict.share).toBe(1)
  expect(built.verdict.explains[0]).toMatch(/held 100% of the run/)

  const half = report([
    span({ name: STAGE.file, endedAt: 100_000 }),
    span({ name: STAGE.providerDrain, endedAt: 50_000, bytes: 10_000 })
  ])
  expect(half.verdict.share).toBeCloseTo(0.5, 5)
})

it('names the stage the wait was on, not the longest stage after it', () => {
  // The read is blocked, so the limiter is its immediate consumer: a stage three
  // positions downstream that happened to hold the run longer is not what the
  // read waited for.
  const built = report([
    span({
      name: STAGE.providerDrain,
      endedAt: 100_000,
      bytes: 4000,
      waitOnConsumerMs: 90_000
    }),
    span({ name: STAGE.slabAssemble, endedAt: 40_000, bytes: 10_000 }),
    span({ name: STAGE.commit, endedAt: 60_000, bytes: 10_000 })
  ])
  expect(built.verdict.limiter).toBe('slab-assemble')
})

it('compares a summed wait with the rail time it was spent on', () => {
  // Two rails each waited three seconds over ten, which is six of twenty on the
  // rails: the stage was not blocked, and a comparison against the merged ten
  // would have said it was.
  const built = report([
    span({
      name: STAGE.providerDrain,
      endedAt: 10_000,
      bytes: 4000,
      waitOnConsumerMs: 3000
    }),
    span({
      name: STAGE.providerDrain,
      endedAt: 10_000,
      bytes: 4000,
      waitOnConsumerMs: 3000
    }),
    span({ name: STAGE.commit, endedAt: 5000, bytes: 10_000 })
  ])
  expect(built.verdict.limiter).toBe('provider-drain')
})

it('names the stage a waiting stage was waiting for', () => {
  // The read was open for almost the whole run and spent nearly all of it with
  // bytes in hand, so it is what the run was waiting on, not what capped it.
  const built = report([
    span({
      name: STAGE.providerDrain,
      endedAt: 95_000,
      bytes: 4000,
      waitOnConsumerMs: 80_000
    }),
    span({
      name: STAGE.commit,
      startedAt: 10_000,
      endedAt: 100_000,
      bytes: 10_000
    })
  ])
  expect(built.verdict.limiter).toBe('commit')
  const said = built.verdict.explains.join(' ')
  expect(said).toMatch(
    /provider-drain waited on it for 1m 20s across 1m 35s on its rails/
  )
  expect(said).not.toMatch(/provider-drain held \d+% of the run/)
})

it('states a wait across the rails it was spent on, not across the run', () => {
  const built = report([
    span({
      name: STAGE.providerDrain,
      endedAt: 50_000,
      bytes: 4000,
      waitOnConsumerMs: 40_000
    }),
    span({
      name: STAGE.providerDrain,
      endedAt: 50_000,
      bytes: 4000,
      waitOnConsumerMs: 40_000
    }),
    span({ name: STAGE.commit, endedAt: 100_000, bytes: 10_000 })
  ])
  const said = built.verdict.explains.join(' ')
  // Eighty seconds of waiting cannot be stated against a fifty second stage.
  expect(said).toMatch(/provider-drain waited on it for 1m 20s across 1m 40s/)
})

it('says a blocked stage waited even when a longer one capped the run', () => {
  const built = report([
    span({
      name: STAGE.providerDrain,
      endedAt: 60_000,
      bytes: 4000,
      waitOnConsumerMs: 50_000
    }),
    span({ name: STAGE.commit, startedAt: 0, endedAt: 100_000, bytes: 10_000 })
  ])
  expect(built.verdict.limiter).toBe('commit')
  const said = built.verdict.explains.join(' ')
  expect(said).toMatch(
    /provider-drain waited on it for 50\.0s across 1m 0s on its rails/
  )
})

it('keeps naming a waiting stage when nothing downstream was measured', () => {
  const built = report([
    span({
      name: STAGE.providerDrain,
      endedAt: 100_000,
      bytes: 4000,
      waitOnConsumerMs: 90_000
    })
  ])
  expect(built.verdict.limiter).toBe('provider-drain')
})

it('names a second stage when the two are within a tenth of each other', () => {
  const built = report([
    span({ name: STAGE.providerDrain, endedAt: 50_000, bytes: 10_000 }),
    span({
      name: STAGE.commit,
      startedAt: 50_000,
      endedAt: 100_000,
      bytes: 10_000
    })
  ])
  expect(built.verdict.limiter).toBe('provider-drain')
  expect(built.verdict.alsoHeld).toBe('commit')
})

it('says a stage is saturated when it runs at its own best, and not when it waits', () => {
  const even = report([
    span({ name: STAGE.commit, startedAt: 0, endedAt: 50_000, bytes: 10_000 }),
    span({
      name: STAGE.commit,
      startedAt: 50_000,
      endedAt: 100_000,
      bytes: 10_000
    })
  ])
  expect(even.verdict.saturated).toBe(true)
  expect(even.verdict.explains.join(' ')).toMatch(/reached its own best rate/)

  const waiting = report([
    span({
      name: STAGE.commit,
      endedAt: 100_000,
      bytes: 1000,
      waitOnConsumerMs: 5000
    }),
    span({
      name: STAGE.commit,
      startedAt: 100_000,
      endedAt: 110_000,
      bytes: 1000
    })
  ])
  // One span ran at a tenth of the other, so the stage is not at its own best.
  expect(waiting.verdict.saturated).toBe(false)
  expect(waiting.verdict.explains.join(' ')).toMatch(
    /waiting for its own consumer/
  )
})

it('says when the run was measured in a background tab', () => {
  const visible = report([span({ name: STAGE.commit, endedAt: 100_000 })])
  expect(visible.verdict.explains.join(' ')).not.toMatch(/background tab/)

  const hidden = buildReport({
    run: { files: 1, bytes: 10_000, seconds: 100 },
    environment: { ...environment, visible: false },
    spans: [span({ name: STAGE.commit, endedAt: 100_000 })],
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
    spans: [span({ name: STAGE.file })],
    provider,
    destination,
    device
  })
  expect(built.verdict.explains.join(' ')).toMatch(
    /measured in a background tab, which the browser slows/
  )
})

it('states the rate of the run from its bytes and its seconds', () => {
  expect(report([span({ name: STAGE.file })]).run.bytesPerSecond).toBe(100)
})

it('states that a stage without bytes has no rate to sit below', () => {
  const built = report([
    span({ name: STAGE.providerHeaders, endedAt: 100_000, bytes: 0 }),
    span({ name: STAGE.providerDrain, endedAt: 20_000, bytes: 10_000 })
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
    span({ name: STAGE.commit, startedAt: 0, endedAt: 0, bytes: 5000 }),
    span({ name: STAGE.commit, startedAt: 0, endedAt: 100_000, bytes: 0 })
  ])
  expect(built.verdict.limiter).toBe('commit')
  expect(built.verdict.ceilingBytesPerSecond).toBeUndefined()
  const said = built.verdict.explains.join(' ')
  expect(said).toMatch(/moved bytes but no span yielded a measurable rate/)
  expect(said).not.toMatch(/no span of this stage moved bytes/)
})

it('states what the destination received beside what the files hold', () => {
  const built = report([
    span({ name: STAGE.commit, endedAt: 100_000, bytes: 3000, sentBytes: 9000 })
  ])
  expect(
    built.stages.find((stage) => stage.name === STAGE.commit)?.sentBytes
  ).toBe(9000)
  expect(built.verdict.explains.join(' ')).toMatch(
    /the destination received 3\.0× the bytes the files hold/
  )
})

it('says nothing about what was sent when nothing measured it', () => {
  const built = report([
    span({ name: STAGE.commit, endedAt: 100_000, bytes: 3000 })
  ])
  expect(built.verdict.explains.join(' ')).not.toMatch(/received/)
})

it('states a retried attempt without claiming the stage performed a read', () => {
  const read = report([
    span({
      name: STAGE.providerDrain,
      endedAt: 100_000,
      bytes: 10_000,
      labels: { retries: 1 }
    })
  ])
  const said = read.verdict.explains.join(' ')
  expect(said).toMatch(/1 attempt was a retry in this stage/)
  // A commit performs no reads, so only a stage that reads may say it did.
  const commit = report([
    span({ name: STAGE.commit, endedAt: 100_000, labels: { retries: 2 } })
  ])
  const stated = commit.verdict.explains.join(' ')
  expect(stated).toMatch(/2 attempts were retries in this stage/)
  expect(stated).not.toMatch(/read/)
})

it('counts a file once, whatever its read needed', () => {
  // A read that failed and was tried again opens a span per attempt under the same
  // trace, so counting spans would state more files and more bytes than moved.
  const { files, bytes } = runFiles([
    span({ name: STAGE.file, trace: 'a-file', endedAt: 10_000, bytes: 400 }),
    span({ name: STAGE.file, trace: 'a-file', endedAt: 20_000, bytes: 1000 }),
    span({ name: STAGE.file, trace: 'b-file', endedAt: 30_000, bytes: 250 })
  ])
  expect({ files, bytes }).toEqual({ files: 2, bytes: 1250 })
})
