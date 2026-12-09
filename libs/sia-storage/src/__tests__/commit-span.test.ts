/** What one commit reports about itself, so a slow destination can be named. */
import { STAGE } from '@sozos/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import { createProfile } from '@sozos/performance'
import type { ByteSize, PackedMetadataDraft, Span } from '@sozos/contracts'
import { createPackedWriter } from '../writer'
import { SiaStorageWriter } from '..'

/** Every test starts on an empty timeline, so one commit cannot answer for another. */
afterEach(() => performance.clearMeasures())

const options = { dataShards: 10, parityShards: 20, maxBufferedSlabs: 1 }
type Port = Parameters<typeof createPackedWriter>[0]

function source(size: number) {
  const data = new Uint8Array(size).fill(5)
  let offset = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= data.byteLength) {
        controller.close()
        return
      }
      const end = Math.min(data.byteLength, offset + 1024)
      controller.enqueue(data.subarray(offset, end))
      offset = end
    }
  })
}

function metadata(size: number): PackedMetadataDraft {
  return {
    id: 'id-photo',
    name: 'photo.jpg',
    type: 'image/jpeg',
    size: size as ByteSize,
    directory: '/',
    createdAt: 1,
    updatedAt: 2
  }
}

function packer() {
  return {
    uploadPacked: vi.fn(() => ({
      async add(data: ReadableStream<Uint8Array>) {
        const reader = data.getReader()
        let total = 0
        for (;;) {
          // oxlint-disable-next-line no-await-in-loop
          const chunk = await reader.read()
          if (chunk.done) break
          total += chunk.value.byteLength
        }
        return total
      },
      async finalize() {
        return [{ id: () => 'object-1', updateMetadata() {} }]
      }
    })),
    updateObjectMetadata: vi.fn(async () => {}),
    pinObject: vi.fn(async () => {})
  }
}

it('records the commit with the bytes it covered and the time it took', async () => {
  const profile = createProfile({ log: false })
  const writer = createPackedWriter(packer() as unknown as Port)
  const size = 4_000
  const result = await writer.writePacked(source(size), metadata(size), {
    ...options,
    meter: profile,
    trace: 'file-id'
  })
  expect(result.success).toBe(true)
  const commit = profile.spans().find((span) => span.name === STAGE.commit)
  expect(commit).toMatchObject({ bytes: size, trace: 'file-id' })
  expect(commit!.endedAt).toBeGreaterThanOrEqual(commit!.startedAt)
})

it('keeps the record when the commit fails, since the destination still spent time', async () => {
  const profile = createProfile({ log: false })
  const sdk = packer()
  sdk.uploadPacked.mockImplementation(() => ({
    async add() {
      throw new Error('host refused')
    },
    async finalize() {
      return []
    }
  }))
  const writer = createPackedWriter(sdk as unknown as Port)
  const size = 1_000
  const result = await writer.writePacked(source(size), metadata(size), {
    ...options,
    meter: profile,
    trace: 'file-id'
  })
  expect(result.success).toBe(false)
  const commits = profile.spans().filter((span) => span.name === STAGE.commit)
  expect(commits).toHaveLength(1)
  // The payload never reached the upload, so the commit carried no bytes.
  expect(commits[0]!.bytes).toBe(0)
})

it('takes the spans a destination measured on its own side of the worker', async () => {
  const profile = createProfile({ log: false })
  const measured = {
    name: 'commit' as const,
    trace: 'id-photo',
    thread: 'worker' as const,
    startedAt: 1,
    endedAt: 9,
    bytes: 4,
    sentBytes: 0,
    waitOnProducerMs: 0,
    waitOnConsumerMs: 0,
    labels: {}
  }
  const writer = new SiaStorageWriter({ meter: () => profile })
  // The worker measures its own commit and hands the span over through the sink of
  // the call, because a meter carries functions and cannot cross the boundary.
  await writer.initialize({
    describe: async () => ({}) as never,
    writePacked: (async (
      _data: ReadableStream<Uint8Array>,
      _metadata: PackedMetadataDraft,
      sent?: { onSpans?(spans: readonly Span[]): void }
    ) => {
      sent?.onSpans?.([measured])
      return { success: true, objectId: 'ack' }
    }) as never
  } as never)
  await writer.writeFile('/photo.jpg', source(4), metadata(4))
  expect(profile.spans()).toEqual([measured])
})

it('times the assembly of the slabs the payload goes into', async () => {
  const profile = createProfile({ log: false })
  const writer = createPackedWriter(packer() as unknown as Port)
  const size = 4_000
  await writer.writePacked(source(size), metadata(size), {
    ...options,
    meter: profile,
    trace: 'file-id'
  })
  const assemble = profile
    .spans()
    .find((span) => span.name === STAGE.slabAssemble)
  // Assembly covers the payload the sink took, which is what a slow sink delays.
  expect(assemble).toMatchObject({ bytes: size, trace: 'file-id' })
  expect(assemble!.endedAt).toBeGreaterThanOrEqual(assemble!.startedAt)
})

it('records the spans a grouped commit measured, once for the whole group', async () => {
  const profile = createProfile({ log: false })
  const workerSpan = {
    name: 'commit' as const,
    trace: 'group',
    thread: 'worker' as const,
    startedAt: 1,
    endedAt: 9,
    bytes: 4,
    sentBytes: 0,
    waitOnProducerMs: 0,
    waitOnConsumerMs: 0,
    labels: {}
  }
  const writer = new SiaStorageWriter({ meter: () => profile })
  await writer.initialize({
    describe: async () => ({}) as never,
    writePacked: async () => ({ success: true, objectId: 'ack' }),
    writeGroup: (async (
      _writes: readonly { data: ReadableStream<Uint8Array> }[],
      sent?: { onSpans?(spans: readonly Span[]): void }
    ) => {
      // One commit served the group, so its spans arrive once for the call.
      sent?.onSpans?.([workerSpan])
      return [1, 2].map(() => ({
        success: true as const,
        objectId: 'ack'
      }))
    }) as never
  } as never)

  await writer.writeGroup!(
    [
      {
        id: 'first',
        path: '/first.bin',
        size: 4 as never,
        metadata: { ...metadata(4), name: 'first.bin' },
        open: async () => source(4)
      },
      {
        id: 'second',
        path: '/second.bin',
        size: 4 as never,
        metadata: { ...metadata(4), name: 'second.bin' },
        open: async () => source(4)
      }
    ],
    undefined
  )

  // One commit served both files, so the same span arrives twice and is kept once.
  expect(profile.spans()).toEqual([workerSpan])
})

it('records what a failed write measured before it failed', async () => {
  const profile = createProfile({ log: false })
  const measured = {
    name: 'commit' as const,
    trace: 'id-photo',
    thread: 'worker' as const,
    startedAt: 1,
    endedAt: 9,
    bytes: 4,
    sentBytes: 0,
    waitOnProducerMs: 0,
    waitOnConsumerMs: 0,
    labels: {}
  }
  const writer = new SiaStorageWriter({ meter: () => profile })
  await writer.initialize({
    describe: async () => ({}) as never,
    writePacked: (async (
      _data: ReadableStream<Uint8Array>,
      _metadata: PackedMetadataDraft,
      sent?: { onSpans?(spans: readonly Span[]): void }
    ) => {
      // The measurement reaches the caller through the call it belongs to, before
      // the failure that followed it.
      sent?.onSpans?.([measured])
      throw new Error('the block was refused')
    }) as never
  } as never)

  const result = await writer.writeFile('/photo.jpg', source(4), metadata(4))
  expect(result.success).toBe(false)
  expect(profile.spans()).toEqual([measured])
})

it('keeps one assembly per file in a group of equal sizes', async () => {
  const profile = createProfile({ log: false })
  const size = 4_000
  const sdk = {
    uploadPacked: vi.fn(() => ({
      async add(data: ReadableStream<Uint8Array>) {
        const reader = data.getReader()
        let total = 0
        for (;;) {
          // oxlint-disable-next-line no-await-in-loop
          const chunk = await reader.read()
          if (chunk.done) return total
          total += chunk.value.byteLength
        }
      },
      async finalize() {
        return [0, 1].map((index) => ({
          id: () => `object-${index}`,
          updateMetadata() {}
        }))
      }
    })),
    updateObjectMetadata: vi.fn(async () => {}),
    pinObject: vi.fn(async () => {})
  }
  const writer = createPackedWriter(sdk as unknown as Port)
  await writer.writeGroup(
    [0, 1].map((index) => ({
      data: source(size),
      metadata: {
        ...metadata(size),
        id: `id-${index}`,
        name: `photo-${index}.jpg`
      }
    })),
    { ...options, meter: profile, trace: 'group' }
  )

  // Equal sizes and one clock tick would give both assemblies one identity, so
  // each carries the file it assembled.
  const assembled = profile
    .spans()
    .filter((span) => span.name === STAGE.slabAssemble)
  expect(assembled.map((span) => span.trace).sort()).toEqual(['id-0', 'id-1'])
  expect(assembled.reduce((total, span) => total + span.bytes, 0)).toBe(
    size * 2
  )
  // One commit served both files, so the commit names the group.
  expect(
    profile.spans().find((span) => span.name === STAGE.commit)
  ).toMatchObject({
    trace: 'group',
    bytes: size * 2
  })
})

it('gives the assembly the trace its read was measured under', async () => {
  const profile = createProfile({ log: false })
  const size = 4_000
  const sdk = {
    uploadPacked: vi.fn(() => ({
      async add(data: ReadableStream<Uint8Array>) {
        const reader = data.getReader()
        let total = 0
        for (;;) {
          // oxlint-disable-next-line no-await-in-loop
          const chunk = await reader.read()
          if (chunk.done) return total
          total += chunk.value.byteLength
        }
      },
      async finalize() {
        return [0, 1].map((index) => ({
          id: () => `object-${index}`,
          updateMetadata() {}
        }))
      }
    })),
    updateObjectMetadata: vi.fn(async () => {}),
    pinObject: vi.fn(async () => {})
  }
  const writer = createPackedWriter(sdk as unknown as Port)
  await writer.writeGroup(
    [0, 1].map((index) => ({
      data: source(size),
      metadata: {
        ...metadata(size),
        id: `id-${index}`,
        name: `photo-${index}.jpg`
      },
      // Two files of one size would share a metadata-derived identity, so the
      // read's own trace is what keeps them apart and joins them to the reader.
      trace: `read-${index}`
    })),
    { ...options, meter: profile, trace: 'group' }
  )
  const assembled = profile
    .spans()
    .filter((span) => span.name === STAGE.slabAssemble)
  expect(assembled.map((span) => span.trace).sort()).toEqual([
    'read-0',
    'read-1'
  ])
})

it('credits a grouped commit with the bytes the upload took', async () => {
  const profile = createProfile({ log: false })
  const refused = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(new Error('the host refused the source'))
    }
  })
  const sdk = {
    uploadPacked: vi.fn(() => ({
      async add(data: ReadableStream<Uint8Array>) {
        const reader = data.getReader()
        let total = 0
        for (;;) {
          // oxlint-disable-next-line no-await-in-loop
          const chunk = await reader.read()
          if (chunk.done) return total
          total += chunk.value.byteLength
        }
      },
      async finalize() {
        return [{ id: () => 'object-0', updateMetadata() {} }]
      }
    })),
    updateObjectMetadata: vi.fn(async () => {}),
    pinObject: vi.fn(async () => {})
  }
  const writer = createPackedWriter(sdk as unknown as Port)
  const results = await writer.writeGroup(
    [
      { data: refused, metadata: { ...metadata(4_000), id: 'id-refused' } },
      { data: source(500), metadata: { ...metadata(500), id: 'id-taken' } }
    ],
    { ...options, meter: profile, trace: 'group' }
  )

  expect(results.map((result) => result.success)).toEqual([false, true])
  // One file never reached the upload, so the commit does not claim its bytes.
  expect(
    profile.spans().find((span) => span.name === STAGE.commit)!.bytes
  ).toBe(500)
})
