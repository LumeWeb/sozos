import { SelectionKind } from '@sozos/contracts'
import { createHash } from 'node:crypto'
import { sha256 } from '@noble/hashes/sha256'
import { describe, expect, it, vi } from 'vitest'
import type { PackedMetadataDraft } from '@sozos/contracts'
import { createPackedWriter } from '../writer'
import { SiaStorageWriter } from '..'
import {
  decodeFileMetadata,
  hasCompleteFileMetadata
} from './__fixtures__/sia-storage/fileMetadata'

const draft = (): PackedMetadataDraft => ({
  id: 'reviewed-id',
  name: 'a.bin',
  type: 'application/octet-stream',
  directory: '',
  size: 5 as PackedMetadataDraft['size'],
  createdAt: 1000,
  updatedAt: 2000
})
function stream(chunks = [Uint8Array.of(83, 105), Uint8Array.of(97, 0, 255)]) {
  let index = 0
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (index === chunks.length) controller.close()
        else controller.enqueue(chunks[index++]!)
      }
    },
    { highWaterMark: 0 }
  )
}
function port(
  options: {
    count?: number
    added?: number | bigint
    consume?: boolean
    fail?: string
  } = {}
) {
  const order: string[] = []
  let encoded: Uint8Array | undefined
  const object = {
    id: () => 'acknowledged',
    updateMetadata(bytes: Uint8Array) {
      order.push('metadata')
      if (options.fail === 'metadata') throw new Error('completion failed')
      encoded = bytes
    }
  }
  const sdk = {
    uploadPacked: vi.fn(() => ({
      async add(data: ReadableStream<Uint8Array>) {
        order.push('add')
        let count = 0
        if (options.consume !== false) {
          const reader = data.getReader()
          while (true) {
            // oxlint-disable-next-line no-await-in-loop
            const value = await reader.read()
            if (value.done) break
            count += value.value.byteLength
          }
          order.push('eof')
        }
        return options.added ?? BigInt(count)
      },
      async finalize() {
        order.push('finalize')
        if (options.fail === 'finalize') throw new Error('finalize failed')
        return Array.from({ length: options.count ?? 1 }, () => object)
      }
    })),
    async updateObjectMetadata() {
      order.push('publish')
      if (options.fail === 'publish') throw new Error('lost reply')
    },
    async pinObject() {
      order.push('pin')
      if (options.fail === 'pin') throw new Error('lost reply')
    }
  }
  return {
    sdk,
    order,
    get encoded() {
      return encoded
    },
    writer: createPackedWriter(sdk)
  }
}
const shards = { dataShards: 10, parityShards: 20 }

describe('worker-owned Sia Storage completion', () => {
  for (const chunks of [
    [Uint8Array.of(83, 105, 97, 0, 255)],
    [
      Uint8Array.of(83),
      new Uint8Array(),
      Uint8Array.of(105, 97),
      Uint8Array.of(0, 255)
    ]
  ])
    it('publishes independently hashed bytes accepted by the pinned actual consumer', async () => {
      const p = port()
      const result = await p.writer.writePacked(stream(chunks), draft(), shards)
      expect(result.success).toBe(true)
      expect(p.order).toEqual([
        'add',
        'eof',
        'finalize',
        'metadata',
        'publish',
        'pin'
      ])
      const metadata = decodeFileMetadata(Uint8Array.from(p.encoded!).buffer)
      expect(hasCompleteFileMetadata(metadata)).toBe(true)
      expect(metadata.hash).toBe(
        `sha256:${createHash('sha256')
          .update(Uint8Array.of(83, 105, 97, 0, 255))
          .digest('hex')}`
      )
      expect(metadata.directory).toBe('')
      expect(metadata.id).toBe('reviewed-id')
    })

  it('hashes binary data across SHA-256 block boundaries with one source consumption', async () => {
    const bytes = Uint8Array.from({ length: 1025 }, (_, i) => i % 256)
    const p = port()
    const source = stream([
      bytes.subarray(0, 63),
      bytes.subarray(63, 64),
      bytes.subarray(64, 513),
      bytes.subarray(513)
    ])
    expect(
      await p.writer.writePacked(
        source,
        { ...draft(), size: bytes.length as PackedMetadataDraft['size'] },
        shards
      )
    ).toMatchObject({ success: true })
    expect(source.locked).toBe(false)
    expect(JSON.parse(new TextDecoder().decode(p.encoded)).hash).toBe(
      `sha256:${createHash('sha256').update(bytes).digest('hex')}`
    )
  })

  for (const providerHash of [undefined, 'md5-not-sha256', 'd'.repeat(64)]) {
    it(`does not reuse provider hash ${providerHash}`, async () => {
      const p = port()
      await p.writer.writePacked(
        stream(),
        { ...draft(), hash: providerHash } as unknown as PackedMetadataDraft,
        shards
      )
      expect(JSON.parse(new TextDecoder().decode(p.encoded)).hash).toBe(
        `sha256:${createHash('sha256')
          .update(Uint8Array.of(83, 105, 97, 0, 255))
          .digest('hex')}`
      )
    })
  }

  it('snapshots the reviewed fields before consuming', async () => {
    const p = port()
    const metadata = draft()
    metadata.directory = 'nested'
    const result = p.writer.writePacked(stream(), metadata, shards)
    metadata.name = 'mutated'
    metadata.id = 'mutated'
    metadata.directory = 'changed'
    await result
    expect(
      decodeFileMetadata(Uint8Array.from(p.encoded!).buffer)
    ).toMatchObject({ id: 'reviewed-id', name: 'a.bin', directory: 'nested' })
  })

  for (const options of [
    { added: 4n },
    { added: 9007199254740993n },
    { consume: false },
    { count: 0 },
    { count: 2 },
    { fail: 'finalize' }
  ]) {
    it(`never publishes incomplete ingestion: ${JSON.stringify(options, (_, v) => (typeof v === 'bigint' ? String(v) : v))}`, async () => {
      const p = port(options)
      expect(
        await p.writer.writePacked(stream(), draft(), shards)
      ).toMatchObject({ success: false, retryable: false })
      expect(p.order).not.toContain('metadata')
      expect(p.order).not.toContain('publish')
    })
  }
  it('does not publish a truncated stream', async () => {
    const p = port()
    expect(
      await p.writer.writePacked(stream([Uint8Array.of(1)]), draft(), shards)
    ).toMatchObject({ success: false })
    expect(p.encoded).toBeUndefined()
  })
  it('does not publish after a source read failure', async () => {
    const p = port()
    const broken = new ReadableStream<Uint8Array>({
      pull(c) {
        c.error(new Error('read failed'))
      }
    })
    expect(await p.writer.writePacked(broken, draft(), shards)).toMatchObject({
      success: false,
      retryable: false
    })
    expect(p.order).toEqual(['add'])
  })
  for (const stage of ['update', 'digest'] as const)
    it(`does not publish after hash ${stage} failure`, async () => {
      const original = sha256.create()
      vi.spyOn(original, stage).mockImplementation(() => {
        throw new Error('hash failed')
      })
      const create = vi.spyOn(sha256, 'create').mockReturnValue(original)
      try {
        const p = port()
        const result = await p.writer.writePacked(stream(), draft(), shards)
        expect(result).toMatchObject({ success: false, retryable: false })
        expect(p.encoded).toBeUndefined()
        expect(p.order).not.toContain('publish')
        if (stage === 'digest')
          expect(result).toMatchObject({
            acknowledgedObjectIds: ['acknowledged']
          })
      } finally {
        create.mockRestore()
      }
    })
  for (const fail of ['metadata', 'publish', 'pin'])
    it(`retains acknowledged IDs when ${fail} fails`, async () => {
      const p = port({ fail })
      expect(
        await p.writer.writePacked(stream(), draft(), shards)
      ).toMatchObject({
        success: false,
        retryable: false,
        acknowledgedObjectIds: ['acknowledged']
      })
    })
  it('tells its owner a sealed object committed even when completion fails', async () => {
    const { sdk, order } = port({ fail: 'publish' })
    const writer = createPackedWriter(sdk, {
      onCommitted: () => order.push('committed')
    })
    expect(await writer.writePacked(stream(), draft(), shards)).toMatchObject({
      success: false,
      retryable: false,
      acknowledgedObjectIds: ['acknowledged']
    })
    expect(order).toEqual([
      'add',
      'eof',
      'finalize',
      'committed',
      'metadata',
      'publish'
    ])
  })
  it('rejects destination zero bytes before opening native upload', async () => {
    const p = port()
    const target = new SiaStorageWriter()
    await target.initialize(p.writer)
    expect(
      await target.writeFile('empty', stream([]), {
        ...draft(),
        size: 0 as PackedMetadataDraft['size']
      })
    ).toMatchObject({
      success: false,
      error: expect.stringContaining('does not support')
    })
    expect(p.sdk.uploadPacked).not.toHaveBeenCalled()
  })
  it('retains prepared logical IDs on repeated target invocation', async () => {
    const p = port()
    const target = new SiaStorageWriter()
    await target.initialize(p.writer)
    const metadata = draft()
    await target.writeFile('a.bin', stream(), metadata)
    const id = JSON.parse(new TextDecoder().decode(p.encoded)).id
    await target.writeFile('a.bin', stream(), metadata)
    expect(JSON.parse(new TextDecoder().decode(p.encoded)).id).toBe(id)
  })
  for (const field of [
    'name',
    'type',
    'directory',
    'size',
    'createdAt',
    'updatedAt',
    'path'
  ] as const)
    it(`does not reuse a logical ID when the same metadata object changes ${field}`, async () => {
      const p = port()
      const target = new SiaStorageWriter()
      await target.initialize(p.writer)
      const metadata = draft()
      await target.writeFile('a.bin', stream(), metadata)
      const id = JSON.parse(new TextDecoder().decode(p.encoded)).id
      let path = 'a.bin'
      if (field === 'path') path = 'other/a.bin'
      else if (field === 'size')
        metadata.size = 1 as PackedMetadataDraft['size']
      else if (field === 'createdAt' || field === 'updatedAt') metadata[field]++
      else metadata[field] += '-changed'
      const input = field === 'size' ? stream([Uint8Array.of(1)]) : stream()
      expect(await target.writeFile(path, input, metadata)).toMatchObject({
        success: true
      })
      expect(JSON.parse(new TextDecoder().decode(p.encoded)).id).not.toBe(id)
    })
})

describe('independent consumer negative controls', () => {
  for (const incomplete of [
    { name: '' },
    { type: '' },
    { createdAt: 0 },
    { updatedAt: 0 },
    { createdAt: NaN },
    { updatedAt: NaN },
    { createdAt: Infinity },
    { updatedAt: Infinity },
    { createdAt: -Infinity },
    { updatedAt: -Infinity }
  ])
    it(`rejects incomplete metadata before consuming or publishing: ${Object.entries(
      incomplete
    )
      .map(([field, value]) => `${field}=${String(value)}`)
      .join(', ')}`, async () => {
      const p = port()
      expect(
        await p.writer.writePacked(
          stream(),
          { ...draft(), ...incomplete },
          shards
        )
      ).toMatchObject({
        success: false,
        retryable: false,
        acknowledgedObjectIds: []
      })
      expect(p.order).toEqual([])
      expect(p.encoded).toBeUndefined()
    })
  it('rejects missing/malformed hash and zero size; canonicalizes bare hex', () => {
    const check = (hash: string, size = 5) =>
      decodeFileMetadata(
        new TextEncoder().encode(
          JSON.stringify({
            ...draft(),
            hash,
            size,
            kind: SelectionKind.File,
            version: 1
          })
        ).buffer
      )
    expect(hasCompleteFileMetadata(check(''))).toBe(false)
    expect(hasCompleteFileMetadata(check('md5:value'))).toBe(false)
    expect(hasCompleteFileMetadata(check('a'.repeat(64), 0))).toBe(false)
    expect(check('a'.repeat(64)).hash).toBe(`sha256:${'a'.repeat(64)}`)
    // Syntax acceptance alone cannot establish that Dropbox digests are SHA-256 of bytes.
    expect(hasCompleteFileMetadata(check('d'.repeat(64)))).toBe(true)
  })
})

it('states the account’s pinned and free space as the numbers a screen shows', async () => {
  const { sdk } = port()
  Object.assign(sdk, {
    account: async () => ({
      accountKey: 'public-account',
      maxPinnedData: 20n,
      pinnedData: 5n,
      pinnedSize: 4n,
      remainingStorage: 15n,
      ready: true,
      app: { id: 'app', name: 'Sia Storage' },
      lastUsed: new Date(1_700_000_000_000)
    })
  })
  const writer = createPackedWriter(sdk)
  expect(await writer.account!()).toEqual({
    limitBytes: 20,
    pinnedBytes: 5,
    freeBytes: 15,
    lastUsedAt: 1_700_000_000_000
  })
})

it('has no account to read when the session cannot answer for one', () => {
  const { sdk } = port()
  const writer = createPackedWriter(sdk)
  expect(writer.account).toBeUndefined()
})
