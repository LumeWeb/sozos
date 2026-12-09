// What a run reports about where its time went, against a source given a known rate.
import { createProfile, rollupSpans, type Profile } from '@sozos/performance'
import {
  delay,
  type FileResource,
  type ReferenceCopyClient,
  PlanMechanism,
  STAGE
} from '@sozos/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import { fixture } from './test-fixture'

/** Every test starts on an empty timeline, so one run cannot answer for another. */
afterEach(() => performance.clearMeasures())

/** The bytes the fake source sends, and how long it takes to send them. */
const BYTES = 10
const TAKES_MS = 60

it('records the source read and states a measured rate from the bytes it saw', async () => {
  const profile = createProfile({ log: false })
  const f = await fixture(1, () => profile)
  const sized = {
    ...f.plan.items[0]!.selection.file,
    size: BYTES as FileResource['size']
  }
  vi.mocked(f.source.getMetadata).mockResolvedValue(sized)
  const plan = await f.engine.prepareBytes(f.source, f.target, [sized])
  vi.mocked(f.source.readFile).mockResolvedValue(
    new ReadableStream<Uint8Array>(
      {
        async start(controller) {
          await delay(TAKES_MS)
          controller.enqueue(new Uint8Array(BYTES))
          controller.close()
        }
      },
      { highWaterMark: 0 }
    )
  )
  // A run reports its rate while it runs, so the live figures are what a person sees.
  const rates: number[] = []
  f.engine.subscribe((snapshot) => {
    rates.push(snapshot.progress.transferRate)
  })
  // The destination drains the stream, since a span closes when its bytes stop.
  vi.mocked(f.target.writeFile).mockImplementation(async (path, data) => {
    const reader = data.getReader()
    /* oxlint-disable-next-line no-await-in-loop -- a stream hands out bytes in order, so the drain is one read after another */
    while (!(await reader.read()).done) continue
    return { success: true, path, objectId: 'ack' }
  })
  await f.engine.executeBytes(plan, f.source, f.target)

  const spans = profile.spans()
  const drains = spans.filter((span) => span.name === STAGE.providerDrain)
  expect(drains).toHaveLength(1)
  expect(drains[0]).toMatchObject({
    bytes: BYTES,
    labels: { adapter: 'source', host: 'example.invalid' }
  })
  for (const name of ['provider-headers', 'provider-first-byte'] as const)
    expect(spans.filter((span) => span.name === name)).toHaveLength(1)

  // The file's own span covers the bytes that moved and nothing else, so a report
  // can attribute a stall to the file that held it rather than to the run.
  const files = spans.filter((span) => span.name === STAGE.file)
  expect(files).toHaveLength(1)
  expect(files[0]!.bytes).toBe(BYTES)
  expect(files[0]!.endedAt).toBeGreaterThanOrEqual(files[0]!.startedAt)

  // The fake sent its bytes in one chunk after TAKES_MS, so the rate the run
  // states lands between half and twice that figure, which is the tolerance here.
  const rate = Math.max(...rates)
  const expected = (BYTES / TAKES_MS) * 1000
  expect(rate).toBeGreaterThan(expected / 2)
  expect(rate).toBeLessThan(expected * 2)
})

it('counts the attempts a file needed before it could be read', async () => {
  const profile = createProfile({ log: false })
  const f = await fixture(1, () => profile)
  const sized = {
    ...f.plan.items[0]!.selection.file,
    size: 1 as FileResource['size']
  }
  vi.mocked(f.source.getMetadata).mockResolvedValue(sized)
  const plan = await f.engine.prepareBytes(f.source, f.target, [sized])
  // A read that failed before the destination was touched is safe to try again,
  // which is the ladder this counts.
  vi.mocked(f.source.readFile)
    .mockRejectedValueOnce(new Error('the host refused'))
    .mockRejectedValueOnce(new Error('the host refused again'))
    .mockResolvedValue(
      new ReadableStream<Uint8Array>(
        {
          start(controller) {
            controller.enqueue(new Uint8Array([1]))
            controller.close()
          }
        },
        { highWaterMark: 0 }
      )
    )
  vi.mocked(f.target.writeFile).mockImplementation(async (path, data) => {
    const reader = data.getReader()
    /* oxlint-disable-next-line no-await-in-loop -- a stream hands out bytes in order, so the drain is one read after another */
    while (!(await reader.read()).done) continue
    return { success: true, path, objectId: 'ack' }
  })

  await f.engine.executeBytes(plan, f.source, f.target)

  // Each attempt is its own span, because the file held the run while the host
  // refused it, and the attempt that succeeded carries the count of the ones
  // before it.
  const files = profile.spans().filter((span) => span.name === STAGE.file)
  expect(files).toHaveLength(3)
  expect(files.map((span) => span.bytes)).toEqual([0, 0, 1])
  expect(files[2]!.labels.retries).toBe(1)
  // Two retries happened, and a stage total is what each span cost rather than a
  // sum of running totals.
  expect(
    rollupSpans(profile.spans()).find((row) => row.name === STAGE.file)!.retries
  ).toBe(2)
})

it('still states a rate once the last file has settled', async () => {
  const profile = createProfile({ log: false })
  const f = await fixture(1, () => profile)
  const sized = {
    ...f.plan.items[0]!.selection.file,
    size: 4 as FileResource['size']
  }
  vi.mocked(f.source.getMetadata).mockResolvedValue(sized)
  const plan = await f.engine.prepareBytes(f.source, f.target, [sized])
  vi.mocked(f.source.readFile).mockImplementation(
    async () =>
      new ReadableStream<Uint8Array>(
        {
          async start(controller) {
            await delay(30)
            controller.enqueue(new Uint8Array(4))
            controller.close()
          }
        },
        { highWaterMark: 0 }
      )
  )
  vi.mocked(f.target.writeFile).mockImplementation(async (path, data) => {
    const reader = data.getReader()
    /* oxlint-disable-next-line no-await-in-loop -- a stream hands out bytes in order, so the drain is one read after another */
    while (!(await reader.read()).done) continue
    return { success: true, path, objectId: 'ack' }
  })
  const rates: number[] = []
  f.engine.subscribe((snapshot) => rates.push(snapshot.progress.transferRate))

  await f.engine.executeBytes(plan, f.source, f.target)

  // The bytes a settled file moved still count, so the last figure states the rate
  // the run achieved instead of dropping to zero when the map empties.
  expect(rates.at(-1)).toBeGreaterThan(0)
})

it('states no rate for a reference run, whatever ran before it', async () => {
  const profile = createProfile({ log: false })
  const f = await fixture(1, () => profile)
  const sized = {
    ...f.plan.items[0]!.selection.file,
    size: 4 as FileResource['size']
  }
  vi.mocked(f.source.getMetadata).mockResolvedValue(sized)
  const bytesPlan = await f.engine.prepareBytes(f.source, f.target, [sized])
  vi.mocked(f.source.readFile).mockResolvedValue(
    new ReadableStream<Uint8Array>(
      {
        async start(controller) {
          await delay(30)
          controller.enqueue(new Uint8Array(4))
          controller.close()
        }
      },
      { highWaterMark: 0 }
    )
  )
  vi.mocked(f.target.writeFile).mockImplementation(async (path, data) => {
    const reader = data.getReader()
    /* oxlint-disable-next-line no-await-in-loop -- a stream hands out bytes in order, so the drain is one read after another */
    while (!(await reader.read()).done) continue
    return { success: true, path, objectId: 'ack' }
  })
  await f.engine.executeBytes(bytesPlan, f.source, f.target)

  const binding = {
    adapter: 'sia-storage',
    deployment: 'https://example.invalid',
    principal: 'account',
    namespace: 'app',
    root: 'objects'
  }
  const client = {
    describe: async () => ({ source: binding, destination: binding }),
    inspect: async (objectId: string) => ({
      objectId,
      size: 7,
      metadata: []
    }),
    copy: async (_bindings: unknown, object: { objectId: string }) => ({
      success: true as const,
      objectId: object.objectId
    })
  } as unknown as ReferenceCopyClient
  const referencePlan = await f.engine.prepareReference(client, [
    { objectId: 'native', policy: { conflict: 'allow-native-upsert' } }
  ])
  const rates: number[] = []
  f.engine.subscribe((snapshot) => {
    if (snapshot.plan.mechanism === PlanMechanism.Reference)
      rates.push(snapshot.progress.transferRate)
  })
  await f.engine.executeReference(referencePlan, client)

  // A reference copy moves nothing through this tab, and the rate of the run before
  // it is not this run's rate.
  expect(rates.length).toBeGreaterThan(0)
  expect(rates.every((rate) => rate === 0)).toBe(true)
})

it('measures a read into the recorder the run asked for when the read happens', async () => {
  // The run's answer changes after the engine exists, which is the point.
  const asked: { meter: Profile | undefined } = { meter: undefined }
  const f = await fixture(1, () => asked.meter)
  const sized = {
    ...f.plan.items[0]!.selection.file,
    size: BYTES as FileResource['size']
  }
  vi.mocked(f.source.getMetadata).mockResolvedValue(sized)
  const plan = await f.engine.prepareBytes(f.source, f.target, [sized])
  vi.mocked(f.source.readFile).mockResolvedValue(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(BYTES))
        controller.close()
      }
    })
  )
  // The destination drains the stream, since a span closes when its bytes stop.
  vi.mocked(f.target.writeFile).mockImplementation(async (path, data) => {
    const reader = data.getReader()
    /* oxlint-disable-next-line no-await-in-loop -- a stream hands out bytes in order, so the drain is one read after another */
    while (!(await reader.read()).done) continue
    return { success: true, path, objectId: 'ack' }
  })
  // The engine outlives a decision to measure, so the recorder is read when a read
  // happens rather than captured when the engine was built.
  asked.meter = createProfile({ log: false })
  await f.engine.executeBytes(plan, f.source, f.target)
  expect(
    asked.meter.spans().filter((span) => span.name === STAGE.providerDrain)
  ).toHaveLength(1)
})
