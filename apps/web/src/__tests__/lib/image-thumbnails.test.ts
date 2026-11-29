import { expect, it, vi } from 'vitest'
import {
  eligibleImage,
  readBoundedImage,
  generateImageThumbnails
} from '@/lib/image-thumbnails'

const onePixel = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg=='
  ),
  (c) => c.charCodeAt(0)
)

it('accepts a bounded static PNG but rejects animated, deceptive, huge and truncated headers', () => {
  expect(eligibleImage(onePixel, 'image/png', onePixel.length)).toBe(true)
  expect(eligibleImage(onePixel, 'image/jpeg', onePixel.length)).toBe(false)
  expect(eligibleImage(onePixel, 'image/png', onePixel.length + 1)).toBe(false)
  const huge = Uint8Array.from(onePixel)
  new DataView(huge.buffer).setUint32(16, 50_000)
  expect(eligibleImage(huge, 'image/png', huge.length)).toBe(false)
  const animated = Uint8Array.from([
    ...onePixel.subarray(0, 33),
    0,
    0,
    0,
    8,
    97,
    99,
    84,
    76,
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    0,
    ...onePixel.subarray(33)
  ])
  expect(eligibleImage(animated, 'image/png', animated.length)).toBe(false)
})

it('caps reads and cancels streams on overflow or abort', async () => {
  const cancel = vi.fn()
  const overflow = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        controller.enqueue(new Uint8Array(6))
      },
      cancel
    },
    { highWaterMark: 0 }
  )
  await expect(readBoundedImage(overflow, 5)).rejects.toThrow('exceeded')
  expect(cancel).toHaveBeenCalledOnce()
  await expect(
    readBoundedImage(new ReadableStream(), 20 * 1024 * 1024 + 1)
  ).rejects.toThrow('input size')
  const waitingCancel = vi.fn()
  const blocked = new ReadableStream<Uint8Array>(
    {
      pull: () => new Promise<void>(() => {}),
      cancel: waitingCancel
    },
    { highWaterMark: 0 }
  )
  const abort = new AbortController()
  const pending = readBoundedImage(blocked, 1, abort.signal)
  abort.abort(new Error('Read cancelled'))
  await expect(pending).rejects.toThrow('Read cancelled')
  expect(waitingCancel).toHaveBeenCalledOnce()
})

it('refuses unsupported browser decoding instead of inventing a derivative', async () => {
  if (
    typeof createImageBitmap === 'function' &&
    typeof OffscreenCanvas === 'function'
  )
    return
  await expect(generateImageThumbnails(onePixel, 'image/png')).rejects.toThrow(
    'cannot generate'
  )
})
