/** One packed upload for several objects: one commit, per-object outcomes. */
import { expect, it, vi } from 'vitest'
import {
  admissionRejected,
  type ByteSize,
  type PackedWriteResult,
  type PackedMetadataDraft
} from '@sozos/contracts'
import { createPackedWriter } from '../writer'
import { decodeFileMetadata } from './__fixtures__/sia-storage/fileMetadata'

function bytes(size: number, fill = 7): Uint8Array {
  return new Uint8Array(size).fill(fill)
}

function source(data: Uint8Array, options: { failAfter?: number } = {}) {
  let offset = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (options.failAfter !== undefined && offset >= options.failAfter) {
        controller.error(new Error('source stream failed'))
        return
      }
      if (offset >= data.byteLength) {
        controller.close()
        return
      }
      const end = Math.min(data.byteLength, offset + 1024)
      controller.enqueue(new Uint8Array(data.subarray(offset, end)))
      offset = end
    }
  })
}

function metadata(name: string, size: number): PackedMetadataDraft {
  return {
    id: `id-${name}`,
    name,
    type: 'image/jpeg',
    size: size as ByteSize,
    directory: '/Plants',
    createdAt: 1,
    updatedAt: 2
  }
}

interface Object {
  id(): string
  updateMetadata(bytes: Uint8Array): void
  free?(): void
}

/** A packer that accepts objects and hands back one per successfully added source. */
function packer(
  options: {
    add?: (
      index: number,
      data: ReadableStream<Uint8Array>
    ) => Promise<number | bigint>
    finalize?: (added: number) => Promise<Object[]>
    cancel?: () => void
    free?: () => void
  } = {}
) {
  const added: number[] = []
  const uploadsStarted: number[] = []
  const objects: Object[] = []
  const uploadPacked = vi.fn(() => {
    uploadsStarted.push(1)
    return {
      async add(data: ReadableStream<Uint8Array>) {
        const index = added.length
        const total = options.add
          ? await options.add(index, data)
          : await consume(data)
        added.push(Number(total))
        const object = {
          id: () => `object-${index}`,
          updateMetadata(encoded: Uint8Array) {
            object.metadata = encoded
          },
          metadata: undefined as Uint8Array | undefined
        }
        objects.push(object)
        return total
      },
      async finalize() {
        if (options.finalize) return options.finalize(added.length)
        return objects.slice(0, added.length)
      },
      ...(options.cancel ? { cancel: options.cancel } : {}),
      ...(options.free ? { free: options.free } : {})
    }
  })
  return { uploadPacked, added, objects, uploadsStarted }
}

async function consume(data: ReadableStream<Uint8Array>): Promise<number> {
  const reader = data.getReader()
  let total = 0
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop
    const chunk = await reader.read()
    if (chunk.done) return total
    total += chunk.value.byteLength
  }
}

const options = { dataShards: 10, parityShards: 20, maxBufferedSlabs: 1 }

it('commits several objects in one packed upload and reports each one', async () => {
  const sdk = packer()
  const publish = vi.fn(async () => {})
  const pin = vi.fn(async () => {})
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: publish,
    pinObject: pin
  })
  const first = bytes(2_000, 1)
  const second = bytes(500, 2)
  const results = await writer.writeGroup!(
    [
      { data: source(first), metadata: metadata('a.jpg', first.byteLength) },
      { data: source(second), metadata: metadata('b.jpg', second.byteLength) }
    ],
    options
  )
  expect(sdk.uploadsStarted).toHaveLength(1)
  expect(sdk.uploadPacked).toHaveBeenCalledWith(options)
  expect(results.map((result) => result.success)).toEqual([true, true])
  expect(
    results.map((result) => (result as { objectId: string }).objectId)
  ).toEqual(['object-0', 'object-1'])
  expect(publish).toHaveBeenCalledTimes(2)
  expect(pin).toHaveBeenCalledTimes(2)
  // Each object carries its own content hash.
  const hashes = sdk.objects.map((object) => {
    const encoded = (object as unknown as { metadata: Uint8Array }).metadata
    return decodeFileMetadata(new Uint8Array(encoded).buffer as ArrayBuffer)
      .hash
  })
  expect(new Set(hashes).size).toBe(2)
})

it('counts a single file’s record and pin against the same permits', async () => {
  // One file is one commit whose tail is the same two requests a group's tail makes
  // per object. A limit that only covered groups would let six single-file copies ask
  // the indexer at once while a group of the same size waited.
  const uploads: { id(): string; updateMetadata(bytes: Uint8Array): void }[][] =
    []
  const uploadPacked = vi.fn(() => {
    const objects: { id(): string; updateMetadata(bytes: Uint8Array): void }[] =
      []
    uploads.push(objects)
    return {
      async add(data: ReadableStream<Uint8Array>) {
        const total = await consume(data)
        const index = objects.length
        objects.push({ id: () => `object-${index}`, updateMetadata() {} })
        return total
      },
      async finalize() {
        return [...objects]
      }
    }
  })
  let inFlight = 0
  let peak = 0
  let release!: () => void
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  const pin = vi.fn(async () => {
    inFlight += 1
    peak = Math.max(peak, inFlight)
    await released
    inFlight -= 1
  })
  const writer = createPackedWriter({
    uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: pin
  })
  const writing = Array.from({ length: 6 }, (_, index) =>
    writer.writePacked(
      source(bytes(100, index + 1)),
      metadata(`${index}.jpg`, 100),
      options
    )
  )
  await vi.waitFor(() => expect(pin).toHaveBeenCalledTimes(4), {
    timeout: 500
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(pin).toHaveBeenCalledTimes(4)
  release()
  const results = await Promise.all(writing)
  expect(results.every((result) => result.success)).toBe(true)
  expect(peak).toBe(4)
})

it('reads a pin refused with no reason as a refusal, not as a clean write', async () => {
  // A port that hands its rejection no argument — `reject()`, a WASM glue call that
  // drops it — rejects with `undefined`, and `undefined` is what a clean run's absent
  // reason looks like too. The answer is carried by a discriminant rather than by the
  // value's truthiness, so a refusal with nothing to say is still a refusal.
  const sdk = packer()
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: () => Promise.reject()
  })
  const data = bytes(100)
  const [result] = await writer.writeGroup!(
    [{ data: source(data), metadata: metadata('1.jpg', data.byteLength) }],
    options
  )
  expect(result).toMatchObject({
    success: false,
    retryable: false,
    error: 'The destination refused this file without saying why'
  })
})

it('names a refusal whose own message is empty', async () => {
  // `new Error()` and `new Error('')` are reasons with nothing in them, and an empty
  // string reaches a screen as a blank line where the reason goes. A refusal is named
  // when it has nothing to say, whichever way it says nothing.
  const sdk = packer()
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: () => Promise.reject(new Error(''))
  })
  const data = bytes(100)
  const [result] = await writer.writeGroup!(
    [{ data: source(data), metadata: metadata('1.jpg', data.byteLength) }],
    options
  )
  expect(result).toMatchObject({
    success: false,
    error: 'The destination refused this file without saying why'
  })
})

it('reports a refused pin’s time for a single file too', async () => {
  // A single-file copy ends in the same two requests, and its row shows the same
  // figure. A pin that times out is exactly the write whose indexer time matters, so
  // the refusal carries what it spent rather than nothing.
  const sdk = packer()
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
      throw new Error('the indexer did not answer the pin')
    }
  })
  const result = await writer.writePacked(
    source(bytes(100)),
    metadata('1.jpg', 100),
    options
  )
  expect(result).toMatchObject({
    success: false,
    retryable: false,
    error: 'the indexer did not answer the pin'
  })
  expect(result.timings?.pinMs).toBeGreaterThanOrEqual(20)
})

it('reports how long a pin that failed took', async () => {
  // A pin that times out is the case where indexer time dominates the run, so its
  // milliseconds are exactly what a report must not drop. The failure leaves the
  // object committed and unpinned, and the time it spent trying is still time.
  const sdk = packer()
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
      throw new Error('the indexer did not answer the pin')
    }
  })
  const data = bytes(100)
  const [result] = await writer.writeGroup!(
    [{ data: source(data), metadata: metadata('1.jpg', data.byteLength) }],
    options
  )
  expect(result).toMatchObject({
    success: false,
    retryable: false,
    error: 'the indexer did not answer the pin'
  })
  expect(result!.timings?.pinMs).toBeGreaterThanOrEqual(20)
})

it('decides an object that cannot name itself instead of leaving its answer empty', async () => {
  // A task that rejects leaves its slot in the outcome list unset, and the caller
  // then reads a result with neither an answer nor a reason. An object is named
  // once, inside the place its outcome is decided, so a name that throws is that
  // object's refusal rather than a hole in the group.
  const uploadPacked = vi.fn(() => {
    const objects = [
      {
        id: () => {
          throw new Error('the object handle is gone')
        },
        updateMetadata() {}
      }
    ]
    return {
      async add(data: ReadableStream<Uint8Array>) {
        return consume(data)
      },
      async finalize() {
        return objects
      }
    }
  })
  const writer = createPackedWriter({
    uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: async () => {}
  })
  const data = bytes(100)
  const results = await writer.writeGroup!(
    [{ data: source(data), metadata: metadata('1.jpg', data.byteLength) }],
    options
  )
  expect(results).toHaveLength(1)
  expect(results[0]).toMatchObject({
    success: false,
    retryable: false,
    error: 'the object handle is gone'
  })
})

it('records and pins four objects at a time, not one after another', async () => {
  // The pin is two round trips to the indexer per file, and a library of small files
  // is thousands of them. One at a time costs the whole library; four at a time is
  // what `@lumeweb/sia-upload-pool` runs its own pins at, so the tail uses the same
  // figure rather than inventing another.
  const sdk = packer()
  let inFlight = 0
  let peak = 0
  let release!: () => void
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  const pin = vi.fn(async () => {
    inFlight += 1
    peak = Math.max(peak, inFlight)
    await released
    inFlight -= 1
  })
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: pin
  })
  const size = 100
  const writes = Array.from({ length: 8 }, (_, index) => ({
    data: source(bytes(size, index + 1)),
    metadata: metadata(`${index}.jpg`, size)
  }))
  const writing = writer.writeGroup!(writes, options)
  // Four have started and the fifth waits for a permit: the tail is bounded, and the
  // bound is the permits rather than the group's size.
  await vi.waitFor(() => expect(pin).toHaveBeenCalledTimes(4))
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(pin).toHaveBeenCalledTimes(4)
  release()
  const results = await writing
  expect(results.every((result) => result.success)).toBe(true)
  expect(peak).toBe(4)
  expect(pin).toHaveBeenCalledTimes(8)
})

it('blames only the object whose source failed, and finishes the rest of the group', async () => {
  // The middle source dies part-way, as a provider reset would. The SDK registers
  // no object for an add that ends in a read error, and still packs the others.
  const sdk = packer()
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: async () => {}
  })
  const results = await writer.writeGroup!(
    [1, 2, 3].map((n) => {
      const data = bytes(2_000, n)
      return {
        data: source(data, n === 2 ? { failAfter: 1024 } : {}),
        metadata: metadata(`${n}.jpg`, data.byteLength)
      }
    }),
    options
  )
  expect(results[1]).toMatchObject({
    success: false,
    effect: 'not-committed',
    retryable: true,
    acknowledgedObjectIds: [],
    error: 'source stream failed'
  })
  expect(results[0]).toMatchObject({ success: true })
  expect(results[2]).toMatchObject({ success: true })
})

it('releases the source stream of an object that failed, so nothing stays locked', async () => {
  const sdk = packer()
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: async () => {}
  })
  const data = bytes(2_000)
  const failing = source(data, { failAfter: 1024 })
  await writer.writeGroup!(
    [
      { data: failing, metadata: metadata('a.jpg', data.byteLength) },
      { data: source(data), metadata: metadata('b.jpg', data.byteLength) }
    ],
    options
  )
  // A locked stream cannot be read or cancelled again by whoever owns it.
  expect(failing.locked).toBe(false)
})

it('frees the packed upload a group abandoned before it committed', async () => {
  // Every add fails, so nothing is sealed: the handle's native slab buffers belong to
  // the process until they are released, and dispose() can no longer reach them once
  // the group has let go of the handle.
  const cancel = vi.fn()
  const free = vi.fn()
  const writer = createPackedWriter({
    uploadPacked: () => ({
      async add() {
        throw new Error('native add failed')
      },
      async finalize() {
        throw new Error('finalize must not run')
      },
      cancel,
      free
    }),
    updateObjectMetadata: async () => {},
    pinObject: async () => {}
  })
  const results = await writer.writeGroup!(
    [
      {
        data: source(bytes(400), { failAfter: 0 }),
        metadata: metadata('a.jpg', 400)
      }
    ],
    options
  )
  expect(results[0]).toMatchObject({ success: false })
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(free).toHaveBeenCalledTimes(1)
})

it('reports where a group’s time went, per file and per commit', async () => {
  const sdk = packer()
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: async () => {}
  })
  const results = await writer.writeGroup!(
    [1, 2].map((n) => {
      const data = bytes(400, n)
      return {
        data: source(data),
        metadata: metadata(`${n}.jpg`, data.byteLength)
      }
    }),
    options
  )
  for (const result of results) {
    const timings = (
      result as {
        timings?: { addMs?: number; sealMs?: number; pinMs?: number }
      }
    ).timings
    expect(timings?.addMs).toBeTypeOf('number')
    // Sealing and pinning are the commit's, so every file in it carries them.
    expect(timings?.sealMs).toBeTypeOf('number')
    expect(timings?.pinMs).toBeTypeOf('number')
  }
})

it('fails the whole group when finalize fails, because no file’s fate is known', async () => {
  const sdk = packer({
    finalize: async () => {
      throw new Error('no more hosts available')
    }
  })
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: async () => {}
  })
  // One commit, one verdict. Returning N independent "unknown" results would
  // tell the caller these were N writes, and hide the block it has to report.
  await expect(
    writer.writeGroup!(
      [1, 2].map((n) => {
        const data = bytes(1_000, n)
        return {
          data: source(data),
          metadata: metadata(`${n}.jpg`, data.byteLength)
        }
      }),
      options
    )
  ).rejects.toThrow('no more hosts available')
})

it('refuses to guess when finalize returns the wrong number of objects', async () => {
  const sdk = packer({ finalize: async () => [] })
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: async () => {}
  })
  await expect(
    writer.writeGroup!(
      [1, 2].map((n) => {
        const data = bytes(400, n)
        return {
          data: source(data),
          metadata: metadata(`${n}.jpg`, data.byteLength)
        }
      }),
      options
    )
  ).rejects.toThrow(/Expected 2 packed objects/)
})

it('calls a refused group not committed, because nothing reached a host', async () => {
  const writer = createPackedWriter({
    uploadPacked: () => {
      throw admissionRejected('A Sia operation is already in progress')
    },
    updateObjectMetadata: async () => {},
    pinObject: async () => {}
  })
  const results = await writer.writeGroup!(
    [1, 2].map((n) => {
      const data = bytes(10, n)
      return {
        data: source(data),
        metadata: metadata(`${n}.jpg`, data.byteLength)
      }
    }),
    options
  )
  for (const result of results)
    expect(result).toMatchObject({
      success: false,
      effect: 'not-committed',
      retryable: true,
      acknowledgedObjectIds: []
    })
})

it('records a sealed object when only its pin failed, so it cannot be mistaken for a non-write', async () => {
  const sdk = packer()
  let pinned = 0
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: async () => {
      pinned++
      if (pinned === 1) throw new Error('pin rejected')
    }
  })
  const results = await writer.writeGroup!(
    [1, 2].map((n) => {
      const data = bytes(300, n)
      return {
        data: source(data),
        metadata: metadata(`${n}.jpg`, data.byteLength)
      }
    }),
    options
  )
  expect(results[0]).toMatchObject({
    success: false,
    retryable: false,
    acknowledgedObjectIds: ['object-0'],
    error: 'pin rejected'
  })
  expect(results[1]).toMatchObject({ success: true, objectId: 'object-1' })
})

it('refuses a short read instead of committing a truncated object', async () => {
  const sdk = packer()
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: async () => {}
  })
  const results = await writer.writeGroup!(
    [
      // Reviewed 2 KB, source ends at 1 KB.
      { data: source(bytes(1_000)), metadata: metadata('short.jpg', 2_000) }
    ],
    options
  )
  expect(results[0]).toMatchObject({
    success: false,
    effect: 'not-committed',
    // The short stream is this file's own, so a retry hands the writer the same bytes
    // and fails the count after the upload is sealed.
    retryable: false,
    error: expect.stringContaining('reviewed size')
  })
})

it('refuses the group when one source is short, instead of sealing an object nobody owns', async () => {
  // The SDK registers an object for every add that returns, so committing the
  // rest of this group would seal a second object beside the two files that
  // matched: nobody can pin it, and the count check would fail the whole bin.
  const finalize = vi.fn(async () => sdk.objects)
  const cancel = vi.fn()
  const free = vi.fn()
  const sdk = packer({ cancel, finalize, free })
  const publish = vi.fn(async () => {})
  const pin = vi.fn(async () => {})
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: publish,
    pinObject: pin
  })
  const results = await writer.writeGroup!(
    [1, 2, 3].map((n) => ({
      // The middle file is reviewed at 2 KB and ends at 1 KB.
      data: source(bytes(n === 2 ? 1_000 : 2_000, n)),
      metadata: metadata(`${n}.jpg`, 2_000)
    })),
    options
  )
  expect(finalize).not.toHaveBeenCalled()
  expect(pin).not.toHaveBeenCalled()
  expect(publish).not.toHaveBeenCalled()
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(free).toHaveBeenCalledTimes(1)
  expect(results[1]).toMatchObject({
    success: false,
    effect: 'not-committed',
    // Retrying the short file writes the same bytes again, so its own count check
    // fails after the upload is sealed: the object would exist with no owner.
    retryable: false,
    acknowledgedObjectIds: [],
    error: expect.stringContaining('reviewed size')
  })
  // The other two never reached a commit either, so retrying them writes nothing twice.
  for (const index of [0, 2])
    expect(results[index]).toMatchObject({
      success: false,
      effect: 'not-committed',
      retryable: true,
      acknowledgedObjectIds: []
    })
})

it('refuses the group when the port takes a different count than the stream produced', async () => {
  const finalize = vi.fn(async () => sdk.objects)
  const pins = vi.fn(async () => {})
  const sdk = packer({
    // The port consumes the whole stream and then reports a count that is not
    // what it read, as a mis-marshalled worker reply would.
    add: async (index, data) => {
      await consume(data)
      return index === 1 ? 1_500 : 2_000
    },
    finalize
  })
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: pins
  })
  const results = await writer.writeGroup!(
    [1, 2, 3].map((n) => ({
      data: source(bytes(2_000, n)),
      metadata: metadata(`${n}.jpg`, 2_000)
    })),
    options
  )
  expect(finalize).not.toHaveBeenCalled()
  expect(pins).not.toHaveBeenCalled()
  expect(results.map((result) => result.success)).toEqual([false, false, false])
  // The port took a different count than the stream produced, and that is the blamed
  // file's own fault, so it is not retryable while the files beside it are.
  for (const result of results)
    expect(result).toMatchObject({
      effect: 'not-committed',
      error: expect.stringContaining('reviewed size')
    })
})

it('cancels sources it never reached when the group fails', async () => {
  const cancelled = vi.fn()
  const sdk = packer({
    add: async (index, data) => {
      if (index === 0) throw new Error('first add failed')
      return consume(data)
    }
  })
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: async () => {}
  })
  const unreached = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(bytes(10))
    },
    cancel: cancelled
  })
  const results = await writer.writeGroup!(
    [
      { data: source(bytes(10)), metadata: metadata('a.jpg', 10) },
      { data: unreached, metadata: metadata('b.jpg', 10) }
    ],
    options
  )
  expect(results.every((result) => result.success === false)).toBe(true)
  expect(cancelled).toHaveBeenCalled()
})

it('reports an unusable draft as that object’s failure and still uploads the others', async () => {
  const sdk = packer()
  const writer = createPackedWriter({
    uploadPacked: sdk.uploadPacked,
    updateObjectMetadata: async () => {},
    pinObject: async () => {}
  })
  const good = bytes(600)
  const results = await writer.writeGroup!(
    [
      { data: source(bytes(0)), metadata: metadata('empty.jpg', 0) },
      { data: source(good), metadata: metadata('good.jpg', good.byteLength) }
    ],
    options
  )
  expect(results[0]).toMatchObject({
    success: false,
    effect: 'not-committed',
    retryable: false,
    error: 'Unsupported Sia Storage file size'
  })
  expect(results[1]).toMatchObject({ success: true })
  expect(sdk.added).toEqual([600])
})

/** The result union has no object ID on failure, so this cast is checkable. */
export type Failure = Extract<PackedWriteResult, { success: false }>
