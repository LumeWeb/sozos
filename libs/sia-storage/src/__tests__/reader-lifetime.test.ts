import { describe, expect, it, vi } from 'vitest'
import { sha256 } from '@noble/hashes/sha256'
import { createPackedWriter, type PackedSdkPort } from '../writer'
import type { PackedMetadataDraft } from '@sozos/contracts'

const draft: PackedMetadataDraft = {
  id: 'reviewed',
  name: 'a',
  type: 'text/plain',
  size: 5 as PackedMetadataDraft['size'],
  directory: '',
  createdAt: 1,
  updatedAt: 1
}
const shards = { dataShards: 10, parityShards: 20 }
const object = { id: () => 'ack', updateMetadata: vi.fn() }
function sdk(
  add: (stream: ReadableStream<Uint8Array>) => Promise<number>
): PackedSdkPort<typeof object> {
  return {
    uploadPacked: () => ({ add, finalize: vi.fn(async () => [object]) }),
    updateObjectMetadata: vi.fn(),
    pinObject: vi.fn()
  }
}
function source(options: { readError?: boolean; cancelError?: boolean } = {}) {
  const cancel = vi.fn(() => {
    if (options.cancelError) throw new Error('cancel failed')
  })
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(c) {
        if (options.readError) c.error(new Error('read failed'))
        else c.enqueue(Uint8Array.of(1))
      },
      cancel
    },
    { highWaterMark: 0 }
  )
  return { stream, cancel }
}
async function consume(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader()
  let count = 0
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop
    const value = await reader.read()
    if (value.done) return count
    count += value.value.length
  }
}

describe('Sia observer source reader ownership', () => {
  for (const stage of ['setup', 'add'])
    for (const cancelError of [false, true]) {
      it(`settles source after ${stage} rejection, cancel rejection=${cancelError}`, async () => {
        const input = source({ cancelError })
        const port = sdk(async () => {
          throw new Error('original add failure')
        })
        if (stage === 'setup')
          port.uploadPacked = () => {
            throw new Error('original setup failure')
          }
        expect(
          await createPackedWriter(port).writePacked(
            input.stream,
            draft,
            shards
          )
        ).toMatchObject({
          success: false,
          error: `original ${stage} failure`,
          acknowledgedObjectIds: []
        })
        expect(input.cancel).toHaveBeenCalledTimes(1)
        expect(input.stream.locked).toBe(false)
      })
    }
  it('releases an errored source without replacing its read error', async () => {
    const input = source({ readError: true })
    expect(
      await createPackedWriter(sdk(consume)).writePacked(
        input.stream,
        draft,
        shards
      )
    ).toMatchObject({ success: false, error: 'read failed' })
    // Errored streams do not invoke the underlying cancellation algorithm.
    expect(input.cancel).not.toHaveBeenCalled()
    expect(input.stream.locked).toBe(false)
  })
  it('cancels and releases the source after a hash update error', async () => {
    const hash = sha256.create()
    vi.spyOn(hash, 'update').mockImplementation(() => {
      throw new Error('hash failed')
    })
    const create = vi.spyOn(sha256, 'create').mockReturnValue(hash)
    const input = source({ cancelError: true })
    try {
      expect(
        await createPackedWriter(sdk(consume)).writePacked(
          input.stream,
          draft,
          shards
        )
      ).toMatchObject({ success: false, error: 'hash failed' })
      expect(input.cancel).toHaveBeenCalledTimes(1)
      expect(input.stream.locked).toBe(false)
    } finally {
      create.mockRestore()
    }
  })
  for (const cancelError of [false, true])
    it(`settles forwarded cancellation once, cancel rejection=${cancelError}`, async () => {
      const input = source({ cancelError })
      const port = sdk(async (stream) => {
        await stream.cancel('native cancellation').catch(() => {})
        throw new Error('original native cancellation')
      })
      expect(
        await createPackedWriter(port).writePacked(input.stream, draft, shards)
      ).toMatchObject({ success: false, error: 'original native cancellation' })
      expect(input.cancel).toHaveBeenCalledTimes(1)
      expect(input.cancel).toHaveBeenCalledWith('native cancellation')
      expect(input.stream.locked).toBe(false)
    })
  it('does not cancel during a legitimate add, then settles its pending read after rejection', async () => {
    let entered!: () => void
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    let fail!: () => void
    const rejected = new Promise<number>((_, reject) => {
      fail = () => reject(new Error('add settled'))
    })
    let resolvePull!: () => void
    const pendingPull = new Promise<void>((resolve) => {
      resolvePull = resolve
    })
    const cancel = vi.fn()
    const input = new ReadableStream<Uint8Array>(
      {
        pull() {
          entered()
          return pendingPull
        },
        cancel
      },
      { highWaterMark: 0 }
    )
    let read!: Promise<ReadableStreamReadResult<Uint8Array>>
    const port = sdk((stream) => {
      read = stream.getReader().read()
      void read.catch(() => {})
      return rejected
    })
    const writing = createPackedWriter(port).writePacked(input, draft, shards)
    await started
    expect(input.locked).toBe(true)
    expect(cancel).not.toHaveBeenCalled()
    fail()
    expect(await writing).toMatchObject({
      success: false,
      error: 'add settled'
    })
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(input.locked).toBe(false)
    resolvePull()
    // No late chunk is forwarded after cleanup of the pending read.
    await expect(read).rejects.toThrow('add settled')
  })
})

describe('reviewed size bounds the bytes handed to native ingestion', () => {
  for (const lengths of [[6], [5, 1]])
    it(`rejects overrun chunks ${lengths.join(',')} before hashing or forwarding`, async () => {
      const inputCancel = vi.fn()
      let pulls = 0
      const input = new ReadableStream<Uint8Array>(
        {
          pull(c) {
            const size = lengths[pulls++]
            if (size === undefined) throw new Error('drained past overrun')
            c.enqueue(new Uint8Array(size))
          },
          cancel: inputCancel
        },
        { highWaterMark: 0 }
      )
      const forwarded: number[] = []
      const hash = sha256.create()
      const update = vi.spyOn(hash, 'update')
      const create = vi.spyOn(sha256, 'create').mockReturnValue(hash)
      const finalize = vi.fn(async () => [object])
      const updateMetadata = vi.fn()
      const pin = vi.fn()
      try {
        const writer = createPackedWriter({
          uploadPacked: () => ({
            async add(data) {
              const reader = data.getReader()
              for (;;) {
                // oxlint-disable-next-line no-await-in-loop
                const part = await reader.read()
                if (part.done) return 5
                forwarded.push(part.value.length)
              }
            },
            finalize
          }),
          updateObjectMetadata: updateMetadata,
          pinObject: pin
        })
        const result = await writer.writePacked(input, draft, shards)
        expect(forwarded).toEqual(lengths.length === 1 ? [] : [5])
        expect(update.mock.calls.map(([bytes]) => bytes.length)).toEqual(
          forwarded
        )
        expect(result).toMatchObject({
          success: false,
          error: expect.stringContaining('exceeds reviewed size')
        })
        expect(pulls).toBe(lengths.length)
        expect(inputCancel).toHaveBeenCalledTimes(1)
        expect(input.locked).toBe(false)
        expect(finalize).not.toHaveBeenCalled()
        expect(updateMetadata).not.toHaveBeenCalled()
        expect(pin).not.toHaveBeenCalled()
      } finally {
        create.mockRestore()
      }
    })
})

describe('settlement preserves finalized evidence', () => {
  it('retains acknowledged IDs and the count failure if cancellation rejects', async () => {
    const input = source({ cancelError: true })
    expect(
      await createPackedWriter(sdk(async () => 5)).writePacked(
        input.stream,
        draft,
        shards
      )
    ).toMatchObject({
      success: false,
      error: 'Sia Storage stream did not completely match the reviewed size',
      acknowledgedObjectIds: ['ack']
    })
    expect(input.cancel).toHaveBeenCalledTimes(1)
    expect(input.stream.locked).toBe(false)
  })
  it('waits for source cancellation settlement rather than releasing its reader early', async () => {
    let cancelling!: () => void
    const started = new Promise<void>((resolve) => {
      cancelling = resolve
    })
    let settle!: () => void
    const completion = new Promise<void>((resolve) => {
      settle = resolve
    })
    const input = new ReadableStream<Uint8Array>(
      {
        cancel() {
          cancelling()
          return completion
        }
      },
      { highWaterMark: 0 }
    )
    let returned = false
    const writing = createPackedWriter(
      sdk(async () => {
        throw new Error('original error')
      })
    )
      .writePacked(input, draft, shards)
      .then((value) => {
        returned = true
        return value
      })
    await started
    expect(input.locked).toBe(true)
    expect(returned).toBe(false)
    settle()
    expect(await writing).toMatchObject({
      success: false,
      error: 'original error'
    })
    expect(input.locked).toBe(false)
  })
})
