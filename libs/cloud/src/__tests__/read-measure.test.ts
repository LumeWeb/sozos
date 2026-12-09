/** The provider read, measured where the spans live: cloud's media seam. */
import { delay, STAGE } from '@sozos/contracts'
import { createProfile } from '@sozos/performance'
import { afterEach, expect, it } from 'vitest'
import { measureRead } from '../media'

/** Every test starts on an empty timeline, so one read cannot answer for another. */
afterEach(() => performance.clearMeasures())

it('times the request, the first byte and the body of a provider read', async () => {
  const profile = createProfile({ log: false })
  const measurement = {
    trace: 'a-file',
    labels: { adapter: 'fixture', host: 'example.invalid' }
  }
  const measured = await measureRead(profile, measurement, async () => {
    await delay(10)
    return new ReadableStream<Uint8Array>(
      {
        start(controller) {
          controller.enqueue(new Uint8Array(4))
          controller.close()
        }
      },
      { highWaterMark: 0 }
    )
  })
  const reader = measured.getReader()
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a stream hands out bytes in order
    const part = await reader.read()
    if (part.done) break
  }

  const spans = profile.spans()
  const drain = spans.find((span) => span.name === STAGE.providerDrain)
  expect(spans.map((span) => span.name)).toEqual(
    expect.arrayContaining([
      'provider-headers',
      'provider-first-byte',
      'provider-drain'
    ])
  )
  // The request itself took the ten milliseconds the fake provider waited.
  expect(
    spans.find((span) => span.name === STAGE.providerHeaders)!.endedAt -
      spans.find((span) => span.name === STAGE.providerHeaders)!.startedAt
  ).toBeGreaterThanOrEqual(10)
  expect(drain?.bytes).toBe(4)
  expect(drain?.labels).toEqual(measurement.labels)
})

it('opens the file before the request, so a provider wait sits inside it', async () => {
  const profile = createProfile({ log: false })
  const measurement = {
    trace: 'a-file',
    labels: { adapter: 'fixture', host: 'example.invalid' }
  }
  const measured = await measureRead(profile, measurement, async () => {
    await delay(10)
    return new ReadableStream<Uint8Array>(
      {
        start(controller) {
          controller.enqueue(new Uint8Array(4))
          controller.close()
        }
      },
      { highWaterMark: 0 }
    )
  })
  const reader = measured.getReader()
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a stream hands out bytes in order
    const part = await reader.read()
    if (part.done) break
  }

  const spans = profile.spans()
  const file = spans.find((span) => span.name === STAGE.file)!
  const headers = spans.find((span) => span.name === STAGE.providerHeaders)!
  const drain = spans.find((span) => span.name === STAGE.providerDrain)!
  // The provider's answer time is the file's wait, so the file has to be open first.
  expect(file.startedAt).toBeLessThanOrEqual(headers.startedAt)
  expect(file.endedAt).toBeGreaterThanOrEqual(drain.endedAt)
  expect(file.bytes).toBe(4)
})

it('ends a failed attempt after the children it holds', async () => {
  const profile = createProfile({ log: false })
  await expect(
    measureRead(
      profile,
      { trace: 'a-file', labels: { adapter: 'fixture' } },
      async () => {
        await delay(5)
        throw new Error('the host refused')
      }
    )
  ).rejects.toThrow('the host refused')

  const spans = profile.spans()
  const file = spans.find((span) => span.name === STAGE.file)!
  expect(file.bytes).toBe(0)
  for (const name of [
    'provider-headers',
    'provider-first-byte',
    'provider-drain'
  ] as const) {
    const child = spans.find((span) => span.name === name)!
    expect(file.startedAt).toBeLessThanOrEqual(child.startedAt)
    expect(file.endedAt).toBeGreaterThanOrEqual(child.endedAt)
  }
})
