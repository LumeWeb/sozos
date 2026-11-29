import process from 'node:process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { FileMetadata } from '@sozos/contracts'
import { createPackedWriter } from '../writer'
import { SiaStorageWriter } from '..'
import {
  decodeFileMetadata,
  hasCompleteFileMetadata
} from './__fixtures__/sia-storage/fileMetadata'

it('cancels a large reviewed source when native upload fails after consuming one chunk', async () => {
  let sent = 0
  const cancel = vi.fn()
  const pin = vi.fn()
  const target = new SiaStorageWriter()
  await target.initialize(
    createPackedWriter({
      uploadPacked: () => ({
        async add(data: ReadableStream<Uint8Array>) {
          const first = await data.getReader().read()
          expect(first.value?.byteLength).toBe(1024 * 1024)
          throw new Error('native upload interrupted')
        },
        async finalize(): Promise<never[]> {
          throw new Error('must not finalize')
        }
      }),
      async updateObjectMetadata() {
        throw new Error('must not publish')
      },
      pinObject: pin
    })
  )
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        sent++
        controller.enqueue(new Uint8Array(1024 * 1024))
      },
      cancel
    },
    { highWaterMark: 0 }
  )
  const result = await target.writeFile('large.bin', stream, {
    name: 'large.bin',
    type: 'application/octet-stream',
    size: 1_500_000_001 as FileMetadata['size'],
    directory: '',
    createdAt: 123,
    updatedAt: 123
  })
  expect(result).toMatchObject({
    success: false,
    retryable: false,
    acknowledgedObjectIds: [],
    error: 'native upload interrupted'
  })
  expect(cancel).toHaveBeenCalledOnce()
  expect(sent).toBeLessThanOrEqual(2)
  expect(pin).not.toHaveBeenCalled()
})

// Explicit opt-in: this test writes and reads 1.5 GB on local disk, not in memory.
it.skipIf(process.env.SOZOS_LARGE_STREAM !== '1')(
  'consumes, commits and reads back a stream beyond 1.5 GB with bounded in-flight bytes',
  async () => {
    const size = 1_500_000_001
    const chunk = new Uint8Array(1024 * 1024)
    for (let i = 0; i < chunk.length; i++) chunk[i] = (i * 31 + 17) & 255
    const directory = await mkdtemp(join(tmpdir(), 'sozos-large-stream-'))
    const path = join(directory, 'uploaded.bin')
    let sent = 0
    let consumed = 0
    let peakInFlight = 0
    let peakArrayBuffers = process.memoryUsage().arrayBuffers
    const baselineArrayBuffers = peakArrayBuffers
    let encoded: Uint8Array | undefined
    let published = false
    const object = {
      id: () => 'large-stream-receipt',
      updateMetadata(bytes: Uint8Array) {
        encoded = bytes
      }
    }
    try {
      const target = new SiaStorageWriter()
      await target.initialize(
        createPackedWriter({
          uploadPacked: () => ({
            async add(stream: ReadableStream<Uint8Array>) {
              const handle = await open(path, 'w')
              const reader = stream.getReader()
              try {
                while (true) {
                  // oxlint-disable-next-line no-await-in-loop
                  const { value, done } = await reader.read()
                  if (done) break
                  let offset = 0
                  while (offset < value.byteLength) {
                    // oxlint-disable-next-line no-await-in-loop
                    const result = await handle.write(
                      value,
                      offset,
                      value.byteLength - offset
                    )
                    if (result.bytesWritten <= 0)
                      throw new Error('No progress writing mock upload')
                    offset += result.bytesWritten
                  }
                  consumed += value.byteLength
                  if (consumed % (64 * chunk.length) < chunk.length)
                    peakArrayBuffers = Math.max(
                      peakArrayBuffers,
                      process.memoryUsage().arrayBuffers
                    )
                }
              } finally {
                reader.releaseLock()
                await handle.close()
              }
              return BigInt(consumed)
            },
            async finalize() {
              return [object]
            }
          }),
          async updateObjectMetadata() {
            expect(encoded).toBeDefined()
          },
          async pinObject() {
            published = true
          }
        })
      )
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (sent === size) {
              controller.close()
              return
            }
            const next = chunk.subarray(0, Math.min(chunk.length, size - sent))
            sent += next.byteLength
            peakInFlight = Math.max(peakInFlight, sent - consumed)
            controller.enqueue(next)
          }
        },
        { highWaterMark: 0 }
      )
      const result = await target.writeFile('/large.bin', stream, {
        name: 'large.bin',
        type: 'application/octet-stream',
        size: size as FileMetadata['size'],
        directory: '',
        createdAt: 123,
        updatedAt: 123
      })
      expect(result).toMatchObject({
        success: true,
        objectId: 'large-stream-receipt'
      })
      expect(published).toBe(true)
      expect(sent).toBe(size)
      expect(consumed).toBe(size)
      expect(peakInFlight).toBeLessThanOrEqual(chunk.length)
      expect(peakArrayBuffers - baselineArrayBuffers).toBeLessThan(
        128 * chunk.length
      )
      const metadata = decodeFileMetadata(Uint8Array.from(encoded!).buffer)
      expect(hasCompleteFileMetadata(metadata)).toBe(true)
      expect(metadata).toMatchObject({
        name: 'large.bin',
        size,
        type: 'application/octet-stream'
      })
      let readBytes = 0
      const independentHash = createHash('sha256')
      for await (const bytes of createReadStream(path, {
        highWaterMark: chunk.length
      })) {
        readBytes += bytes.byteLength
        independentHash.update(bytes)
        expect(bytes[0]).toBe(17)
      }
      expect(readBytes).toBe(size)
      expect(metadata.hash).toBe(`sha256:${independentHash.digest('hex')}`)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  },
  240_000
)
