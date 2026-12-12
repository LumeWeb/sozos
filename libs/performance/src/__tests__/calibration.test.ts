import { STAGE } from '@sozos/contracts'
import { afterEach, expect, it } from 'vitest'
import { calibrateCase } from '../testing'

/** Every case starts on an empty timeline, so one run cannot answer for another. */
afterEach(() => performance.clearMeasures())

it('names the source when the source is what is capped', async () => {
  const report = await calibrateCase({
    bytes: 2_000_000,
    sourceBytesPerSecond: 2_000_000,
    commitSeconds: 0.01
  })
  expect(report.verdict.limiter).toBe('provider-drain')
})

it('names the destination when the destination is what is capped', async () => {
  const report = await calibrateCase({
    bytes: 2_000_000,
    sourceBytesPerSecond: 8_000_000,
    destinationBytesPerSecond: 2_000_000,
    commitSeconds: 0.2
  })
  expect(report.verdict.limiter).toBe('commit')
  // The commit took the second a two-megabyte payload needs at two megabytes a
  // second, so the case states the cap rather than a duration that implies one.
  expect(
    report.stages.find((s) => s.name === STAGE.commit)!.seconds
  ).toBeGreaterThan(0.8)
}, 15_000)

it('names the hand-off when the worker side stalls', async () => {
  const report = await calibrateCase({
    bytes: 2_000,
    sourceBytesPerSecond: 2_000_000,
    commitSeconds: 0.01,
    handoffStallSeconds: 0.4
  })
  expect(report.verdict.limiter).toBe('slab-handoff')
})

it('states the bytes each stage moved, so a stage cannot report work it did not do', async () => {
  const report = await calibrateCase({
    bytes: 2_000,
    sourceBytesPerSecond: 2_000_000,
    commitSeconds: 0.01
  })
  const bytes = report.stages.map((stage) => [stage.name, stage.bytes])
  expect(bytes).toContainEqual(['provider-drain', 2_000])
  expect(bytes).toContainEqual(['commit', 2_000])
})

it('counts the attempts a file cost, so a retried read is visible in the report', async () => {
  const report = await calibrateCase({
    bytes: 2 * 1024,
    sourceBytesPerSecond: 2 * 1024,
    commitSeconds: 0.01,
    retries: 3
  })
  const file = report.stages.find((stage) => stage.name === STAGE.file)
  expect(file?.retries).toBe(3)
  // A file span covers the whole pipeline and never names itself the limiter.
  expect(report.verdict.limiter).not.toBe('file')
})
