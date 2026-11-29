import { expect, it, vi } from 'vitest'
import { createPackedWriter } from '../writer'
import type { ByteSize } from '@sozos/contracts'

function fixture() {
  const object = {
    id: () => 'known-object',
    updateMetadata: vi.fn(),
    free: vi.fn()
  }
  const upload = {
    add: vi.fn(async (data: ReadableStream<Uint8Array>) =>
      new Response(data).arrayBuffer().then((b) => b.byteLength)
    ),
    finalize: vi.fn(async () => [object]),
    cancel: vi.fn(),
    free: vi.fn()
  }
  const sdk = {
    uploadPacked: () => upload,
    updateObjectMetadata: vi.fn(async () => {}),
    pinObject: vi.fn(async () => {})
  }
  const writer = createPackedWriter(sdk)
  const write = () =>
    writer.writePacked(
      new ReadableStream({
        start(c) {
          c.enqueue(Uint8Array.of(7))
          c.close()
        }
      }),
      {
        id: 'file',
        name: 'file.bin',
        type: 'application/octet-stream',
        directory: '',
        size: 1 as ByteSize,
        createdAt: 1,
        updatedAt: 2
      },
      {
        dataShards: 1,
        parityShards: 1
      }
    )
  return { writer, object, upload, sdk, write }
}

it('retains finalized objects until owner disposal and never frees a consumed upload', async () => {
  const f = fixture()
  await expect(f.write()).resolves.toMatchObject({
    success: true,
    objectId: 'known-object',
    contentHash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/)
  })
  expect(f.object.free).not.toHaveBeenCalled()
  f.writer.dispose()
  f.writer.dispose()
  expect(f.object.free).toHaveBeenCalledOnce()
  expect(f.upload.free).not.toHaveBeenCalled()
  expect(f.upload.cancel).not.toHaveBeenCalled()
  await expect(f.write()).resolves.toMatchObject({
    success: false,
    retryable: false
  })
})

it('cancels and frees an unconsumed failed upload during owner disposal', async () => {
  const f = fixture()
  const failure = new Error('controlled read failed')
  f.upload.add.mockRejectedValue(failure)
  await expect(f.write()).resolves.toMatchObject({
    success: false,
    error: 'controlled read failed'
  })
  f.writer.dispose()
  expect(f.upload.cancel).toHaveBeenCalledOnce()
  expect(f.upload.free).toHaveBeenCalledOnce()
  expect(f.object.free).not.toHaveBeenCalled()
})

it('does not free an upload consumed by a failed finalize call', async () => {
  const f = fixture()
  f.upload.finalize.mockRejectedValue(new Error('controlled finalize failure'))
  await expect(f.write()).resolves.toMatchObject({ success: false })
  f.writer.dispose()
  expect(f.upload.free).not.toHaveBeenCalled()
})

it('releases all returned objects even when cardinality checking fails', async () => {
  const f = fixture()
  const other = { ...f.object, id: () => 'other-object', free: vi.fn() }
  f.upload.finalize.mockResolvedValue([f.object, other])
  await expect(f.write()).resolves.toMatchObject({
    success: false,
    acknowledgedObjectIds: ['known-object', 'other-object']
  })
  f.writer.dispose()
  expect(f.object.free).toHaveBeenCalledOnce()
  expect(other.free).toHaveBeenCalledOnce()
  expect(f.sdk.pinObject).not.toHaveBeenCalled()
})

it('denies disposal while a native pin is pending', async () => {
  const f = fixture()
  let entered!: () => void
  let release!: () => void
  const pinning = new Promise<void>((resolve) => {
    entered = resolve
  })
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  f.sdk.pinObject.mockImplementation(async () => {
    entered()
    await gate
  })
  const work = f.write()
  await pinning
  try {
    expect(() => f.writer.dispose()).toThrow('busy')
    expect(f.object.free).not.toHaveBeenCalled()
  } finally {
    release()
  }
  await work
  f.writer.dispose()
  expect(f.object.free).toHaveBeenCalledOnce()
})
