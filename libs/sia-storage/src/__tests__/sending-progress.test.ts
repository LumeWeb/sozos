/** What the destination says while it is sending a block, and what it costs. */
import { expect, it, vi } from 'vitest'
import {
  STAGE,
  type ByteSize,
  type PackedMetadataDraft
} from '@sozos/contracts'
import { createPackedWriter } from '../writer'
import {
  DATA_SHARDS,
  OPTIMAL_DATA_BYTES,
  PARITY_SHARDS,
  SECTOR_BYTES
} from '@lumeweb/sia-upload-pool'
import { createProfile } from '@sozos/performance'

const TOTAL_SHARDS = DATA_SHARDS + PARITY_SHARDS

const options = { dataShards: 10, parityShards: 20, maxBufferedSlabs: 1 }
type Port = Parameters<typeof createPackedWriter>[0]

function source(size: number) {
  const data = new Uint8Array(size).fill(3)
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

/** A packer that plays shard reports the way the SDK does, duplicates and all. */
function packer(
  reports: { slabIndex: number; shardIndex: number }[],
  config: { reject?: boolean } = {}
) {
  return {
    uploadPacked: vi.fn((configuration: Record<string, unknown>) => {
      if (config.reject && 'onShardUploaded' in configuration)
        throw new Error('Unsupported packed configuration')
      const report = configuration.onShardUploaded as
        ((shard: { slabIndex: number; shardIndex: number }) => void) | undefined
      return {
        async add(data: ReadableStream<Uint8Array>) {
          const reader = data.getReader()
          let total = 0
          for (;;) {
            // oxlint-disable-next-line no-await-in-loop
            const chunk = await reader.read()
            if (chunk.done) break
            total += chunk.value.byteLength
          }
          for (const shard of reports) report?.(shard)
          return total
        },
        async finalize() {
          return [{ id: () => 'object-1', updateMetadata() {} }]
        }
      }
    }),
    updateObjectMetadata: vi.fn(async () => {}),
    pinObject: vi.fn(async () => {})
  }
}

it('counts parts of the block as they land, once each', async () => {
  const sdk = packer([
    { slabIndex: 0, shardIndex: 0 },
    { slabIndex: 0, shardIndex: 1 },
    // A shard retried against another host arrives twice, and is still one part.
    { slabIndex: 0, shardIndex: 1 }
  ])
  const onSending = vi.fn()
  const writer = createPackedWriter(sdk as unknown as Port)
  const size = 4_000
  const result = await writer.writePacked(source(size), metadata(size), {
    ...options,
    onSending
  })
  expect(result.success).toBe(true)
  expect(onSending).toHaveBeenCalledTimes(2)
  expect(onSending.mock.calls[1]![0]).toMatchObject({
    parts: 2,
    totalParts: TOTAL_SHARDS,
    bytes: size,
    totalBytes: size
  })
  const first = onSending.mock.calls[0]![0]
  expect(first.elapsedMs).toBeGreaterThanOrEqual(0)
})

it('states what the shards cost on the commit that sent them', async () => {
  const sdk = packer([
    { slabIndex: 0, shardIndex: 0 },
    { slabIndex: 0, shardIndex: 1 },
    // One part arrived twice, which the wire paid for once.
    { slabIndex: 0, shardIndex: 1 }
  ])
  const profile = createProfile({ log: false })
  const writer = createPackedWriter(sdk as unknown as Port)
  const size = 4000
  const result = await writer.writePacked(source(size), metadata(size), {
    ...options,
    meter: profile
  })
  expect(result.success).toBe(true)
  const [commit] = profile.spans().filter((span) => span.name === STAGE.commit)
  // A part of a slab is one sector on the wire, so two parts are two sectors and
  // the payload is what the caller reviewed.
  expect(commit?.sentBytes).toBe(2 * SECTOR_BYTES)
  expect(commit?.bytes).toBe(size)
})

it('counts parts across every slab the commit spans', async () => {
  const sdk = packer([{ slabIndex: 1, shardIndex: 0 }])
  const onSending = vi.fn()
  const writer = createPackedWriter(sdk as unknown as Port)
  // Two slabs of payload, so a part in the second slab is part 31 of 60.
  const size = OPTIMAL_DATA_BYTES * 2 - 1
  await writer.writePacked(source(size), metadata(size), {
    ...options,
    onSending
  })
  expect(onSending.mock.calls[0]![0]).toMatchObject({
    parts: 1,
    totalParts: TOTAL_SHARDS * 2
  })
})

it('writes anyway when the port refuses to report progress', async () => {
  const sdk = packer([{ slabIndex: 0, shardIndex: 0 }], { reject: true })
  const onSending = vi.fn()
  const writer = createPackedWriter(sdk as unknown as Port)
  const size = 1_000
  const result = await writer.writePacked(source(size), metadata(size), {
    ...options,
    onSending
  })
  expect(result.success).toBe(true)
  // Nothing to observe, and nothing sent that the endpoint would reject.
  expect(onSending).not.toHaveBeenCalled()
  expect(sdk.uploadPacked).toHaveBeenLastCalledWith({
    dataShards: 10,
    parityShards: 20,
    maxBufferedSlabs: 1
  })
})

it('counts a block when its last part lands, not when the count rounds up', async () => {
  const reports = [
    ...Array.from({ length: TOTAL_SHARDS - 1 }, (_, shardIndex) => ({
      slabIndex: 0,
      shardIndex
    })),
    { slabIndex: 0, shardIndex: TOTAL_SHARDS }
  ]
  const sdk = packer(reports)
  const onSending = vi.fn()
  const writer = createPackedWriter(sdk as unknown as Port)
  const size = 4_000
  await writer.writePacked(source(size), metadata(size), {
    ...options,
    onSending
  })
  const blocks = onSending.mock.calls.map(
    (call) => (call[0] as { blocksSent: number }).blocksSent
  )
  // Twenty-nine of thirty parts is no block at all, and the thirtieth is one.
  expect(blocks.slice(0, -1).every((count) => count === 0)).toBe(true)
  expect(blocks.at(-1)).toBe(1)
})

it('counts blocks across a commit whose parts arrive interleaved', async () => {
  // Slab 1 finishes first, then slab 0: two blocks, whichever order they arrive.
  const first = Array.from({ length: TOTAL_SHARDS }, (_, shardIndex) => ({
    slabIndex: 1,
    shardIndex
  }))
  const second = Array.from({ length: TOTAL_SHARDS }, (_, shardIndex) => ({
    slabIndex: 0,
    shardIndex
  }))
  const sdk = packer([...first, ...second])
  const onSending = vi.fn()
  const writer = createPackedWriter(sdk as unknown as Port)
  // Two slabs of payload, so the commit holds two blocks.
  const size = OPTIMAL_DATA_BYTES * 2 - 1
  await writer.writePacked(source(size), metadata(size), {
    ...options,
    onSending
  })
  const counts = onSending.mock.calls.map(
    (call) => (call[0] as { blocksSent: number }).blocksSent
  )
  expect(counts[TOTAL_SHARDS - 1]).toBe(1)
  expect(counts.at(-1)).toBe(2)
})
