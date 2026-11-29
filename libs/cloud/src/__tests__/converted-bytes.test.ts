import { expect, it } from 'vitest'
import type { FileResource } from '@sozos/contracts'
import {
  bytesStream,
  ConvertedBytes,
  drainStream,
  isConverted
} from '../converted-bytes'

/** What a consumer reading forwards sees. */
async function contents(stream: ReadableStream<Uint8Array>): Promise<number[]> {
  return [...(await drainStream(stream))]
}

it('tells a converted document from a stored file', () => {
  const stored = { id: 'a' } as unknown as FileResource
  const document = {
    id: 'b',
    converted: {
      from: 'application/vnd.google-apps.document',
      label: 'Google Doc'
    }
  } as unknown as FileResource
  expect(isConverted(document)).toBe(true)
  expect(isConverted(stored)).toBe(false)
  expect(isConverted(null)).toBe(false)
})

it('serves exactly the range it was asked for', async () => {
  const bytes = Uint8Array.of(1, 2, 3, 4, 5)
  expect(await contents(bytesStream(bytes))).toEqual([1, 2, 3, 4, 5])
  expect(await contents(bytesStream(bytes, { start: 1, end: 3 }))).toEqual([
    2, 3, 4
  ])
  // A range past the end yields what exists.
  expect(await contents(bytesStream(bytes, { start: 3, end: 99 }))).toEqual([
    4, 5
  ])
})

it('serves a range as a view, not a copy of the bytes it keeps', () => {
  // The cache holds the document; a range is a subarray of it, so serving the
  // same bytes twice costs nothing the second time.
  const bytes = Uint8Array.of(1, 2, 3, 4)
  expect(bytesStream(bytes, { start: 1, end: 2 }).constructor).toBeTruthy()
  const sliced = bytesStream(bytes, { start: 1, end: 2 })
  return sliced
    .getReader()
    .read()
    .then(({ value }) => {
      expect(value?.buffer).toBe(bytes.buffer)
    })
})

it('remembers the length of what it could not keep', () => {
  const cache = new ConvertedBytes(8)
  expect(cache.remember('big', new Uint8Array(9))).toBe(9)
  expect(cache.size('big')).toBe(9)
  expect(cache.bytes('big')).toBeUndefined()
})

it('keeps the newest bytes inside its budget and drops the oldest', () => {
  const cache = new ConvertedBytes(10)
  cache.remember('first', new Uint8Array(6))
  cache.remember('second', new Uint8Array(6))
  expect(cache.size('first')).toBe(6)
  expect(cache.bytes('first')).toBeUndefined()
  expect(cache.bytes('second')).not.toBeUndefined()
})

it('keeps the bytes it was handed rather than a copy of them', () => {
  // The document is held once: the array the measurement returned is the array
  // the write is served from.
  const cache = new ConvertedBytes(1024)
  const bytes = Uint8Array.of(1, 2, 3)
  cache.remember('doc', bytes)
  expect(cache.bytes('doc')).toBe(bytes)
})

it('re-measuring one document does not count its bytes twice', () => {
  const cache = new ConvertedBytes(8)
  cache.remember('doc', new Uint8Array(6))
  cache.remember('doc', new Uint8Array(6))
  // 12 held against an 8-byte budget would evict the entry just stored.
  expect(cache.bytes('doc')?.byteLength).toBe(6)
  expect(cache.size('doc')).toBe(6)
})

it('measures an export without holding more than its budget', async () => {
  const cache = new ConvertedBytes(8)
  let pulled = 0
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1
      if (pulled > 4) return controller.close()
      controller.enqueue(new Uint8Array(4))
    }
  })
  // Sixteen bytes through an eight-byte budget: the length is exact and the body
  // is not kept, so a large export costs its chunks and not its size.
  expect(await cache.measure('doc', stream)).toBe(16)
  expect(cache.size('doc')).toBe(16)
  expect(cache.bytes('doc')).toBeUndefined()
})

it('keeps an export that fits while measuring it', async () => {
  const cache = new ConvertedBytes(1024)
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Uint8Array.of(1, 2))
      controller.enqueue(Uint8Array.of(3))
      controller.close()
    }
  })
  expect(await cache.measure('doc', stream)).toBe(3)
  expect([...cache.bytes('doc')!]).toEqual([1, 2, 3])
})
