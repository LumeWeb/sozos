import { expect, it } from 'vitest'
import { ownSource } from '../owned-source'

it('keeps ownership when producer cancellation synchronously triggers abandonment', async () => {
  const abandoned = new AbortController()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const original = new ReadableStream<Uint8Array>(
    {
      cancel() {
        abandoned.abort(new Error('reentrant abandonment'))
        return gate
      }
    },
    { highWaterMark: 0 }
  )
  const source = ownSource(original, abandoned.signal)
  const settling = source.settle(new Error('first cancellation'))
  try {
    await Promise.resolve()
    await Promise.resolve()
    expect(original.locked).toBe(true)
  } finally {
    release()
    await settling
  }
  expect(original.locked).toBe(false)
})
