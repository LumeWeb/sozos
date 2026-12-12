import { createHash } from 'node:crypto'
import { DEFAULT_INDEXER_URL, delay, SelectionKind } from '@sozos/contracts'
import { describe, expect, it, vi } from 'vitest'
import {
  createMockSia,
  type MockSia,
  type MockRun,
  type ActorRef,
  type PackedSdk
} from '@lumeweb/sia-testing/mock'
import { SiaStorageWriter, encodeFileMetadata, siaStorageApplication } from '..'
import { createPackedWriter } from '../writer'
import { admissionRejected, type FileMetadata } from '@sozos/contracts'

const metadata: FileMetadata = {
  name: 'photo.bin',
  type: 'application/octet-stream',
  size: 5 as FileMetadata['size'],
  directory: 'Photos/Vacation',
  createdAt: 1000,
  updatedAt: 2000
}
const app = {
  id: 'a'.repeat(64),
  name: 'Target tests',
  description: 'Disposable synthetic files',
  serviceUrl: 'https://example.invalid'
}

function source() {
  let sent = false
  let eof = false
  return {
    get eof() {
      return eof
    },
    stream: new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (sent) {
            eof = true
            controller.close()
          } else {
            sent = true
            controller.enqueue(Uint8Array.of(83, 105, 97, 0, 255))
          }
        }
      },
      { highWaterMark: 0 }
    )
  }
}

async function withTarget(
  use: (input: {
    target: SiaStorageWriter
    mock: MockSia
    run: MockRun
    actor: ActorRef
    sdk: PackedSdk<'node'>
  }) => Promise<void>,
  options?: { rails?: () => number; uploadSlabs?: () => number }
) {
  const mock = createMockSia()
  try {
    await mock.run({ app }, async (run) => {
      const actor = mock.actor('target writer')
      const sdk = mock.packedSdk({
        access: run.ownerAccess,
        as: actor,
        platform: 'node',
        maxBytes: 1024,
        maxObjects: 4
      })
      const target = new SiaStorageWriter(options)
      await target.initialize(createPackedWriter(sdk))
      try {
        await use({ target, mock, run, actor, sdk })
      } finally {
        await sdk.close()
      }
    })
  } finally {
    await mock.close()
  }
}

describe('SiaStorageWriter', () => {
  it('registers under the Sia Storage application identity', () => {
    expect(new SiaStorageWriter().getAppMeta()).toEqual({
      id: new Uint8Array([
        172, 56, 217, 28, 251, 37, 13, 80, 130, 10, 12, 101, 134, 40, 102, 43,
        140, 45, 207, 198, 165, 243, 254, 77, 87, 85, 235, 10, 123, 103, 238,
        172
      ]),
      name: 'Sia Storage',
      description: 'Privacy-first, decentralized cloud storage',
      serviceUrl: DEFAULT_INDEXER_URL
    })
  })
  it('adds a distinct same-path version without deleting the earlier object', async () => {
    await withTarget(async ({ target, mock, run }) => {
      const first = await target.writeFile(
        '/Photos/Vacation/photo.bin',
        source().stream,
        metadata
      )
      const second = await target.versions.addVersion(
        '/Photos/Vacation/photo.bin',
        source().stream,
        metadata
      )
      expect(first.success).toBe(true)
      expect(second.success).toBe(true)
      expect(second.objectId).not.toBe(first.objectId)
      expect(second.receipt?.metadataId).not.toBe(first.receipt?.metadataId)
      const reader = mock.reader({
        access: run.ownerAccess,
        as: mock.actor('verify both versions')
      })
      try {
        const rows = await reader.objects({ offset: 0, limit: 10 })
        expect(rows.objects.map((row) => row.id).sort()).toEqual(
          [first.objectId!, second.objectId!].sort()
        )
        expect(
          rows.objects
            .map((row) => JSON.parse(new TextDecoder().decode(row.metadata)))
            .map((meta) => [meta.name, meta.directory])
        ).toEqual([
          ['photo.bin', 'Photos/Vacation'],
          ['photo.bin', 'Photos/Vacation']
        ])
      } finally {
        await reader.close()
      }
    })
  })
  it('records a confirmed new object before deleting only the reviewed current object', async () => {
    await withTarget(async ({ target, mock, run, sdk }) => {
      const old = await target.writeFile(
        '/Photos/Vacation/photo.bin',
        source().stream,
        metadata
      )
      expect(old.success).toBe(true)
      const entries = [
        {
          path: '/Photos/Vacation/photo.bin',
          id: old.objectId!,
          size: 5,
          updatedAt: 2000,
          isCurrent: true
        }
      ]
      const inspectExisting = vi.fn(async () => entries)
      let recorded = false
      const deleteObject = vi.fn(async (id: string) => {
        expect(recorded).toBe(true)
        expect(id).toBe(old.objectId)
        const reader = mock.reader({
          access: run.ownerAccess,
          as: mock.actor('check upload before removal')
        })
        try {
          expect(
            (await reader.objects({ offset: 0, limit: 10 })).objects
          ).toHaveLength(2)
        } finally {
          await reader.close()
        }
      })
      await target.initialize({
        ...createPackedWriter(sdk),
        inspectExisting,
        deleteObject
      })
      const current = await target.overwrite?.observeCurrent(
        '/Photos/Vacation/photo.bin'
      )
      expect(current).toEqual({ id: old.objectId })
      const result = await target.overwrite!.uploadThenRemoveCurrent(
        '/Photos/Vacation/photo.bin',
        old.objectId!,
        source().stream,
        metadata,
        async (uploaded) => {
          expect(uploaded.objectId).not.toBe(old.objectId)
          recorded = true
        }
      )
      expect(result.success).toBe(true)
      expect(deleteObject).toHaveBeenCalledExactlyOnceWith(old.objectId)
    })
  })
  it('keeps the old object when a confirmed upload cannot be durably recorded', async () => {
    await withTarget(async ({ target, sdk }) => {
      const old = await target.writeFile(
        '/Photos/Vacation/photo.bin',
        source().stream,
        metadata
      )
      const deleteObject = vi.fn(async () => {})
      await target.initialize({
        ...createPackedWriter(sdk),
        inspectExisting: vi.fn(async () => [
          {
            path: '/Photos/Vacation/photo.bin',
            id: old.objectId!,
            size: 5,
            updatedAt: 2000,
            isCurrent: true
          }
        ]),
        deleteObject
      })
      await expect(
        target.overwrite!.uploadThenRemoveCurrent(
          '/Photos/Vacation/photo.bin',
          old.objectId!,
          source().stream,
          metadata,
          async () => {
            throw new Error('checkpoint unavailable')
          }
        )
      ).rejects.toThrow(/checkpoint unavailable/)
      expect(deleteObject).not.toHaveBeenCalled()
    })
  })
  it('never uses a previous account session to remove an object after reconnecting', async () => {
    await withTarget(async ({ target, sdk }) => {
      const old = await target.writeFile(
        '/Photos/Vacation/photo.bin',
        source().stream,
        metadata
      )
      const deleteObject = vi.fn(async () => {})
      await target.initialize({
        ...createPackedWriter(sdk),
        inspectExisting: vi.fn(async () => [
          {
            path: '/Photos/Vacation/photo.bin',
            id: old.objectId!,
            size: 5,
            updatedAt: 2000,
            isCurrent: true
          }
        ]),
        deleteObject
      })
      const capability = target.overwrite!
      const result = await capability.uploadThenRemoveCurrent(
        '/Photos/Vacation/photo.bin',
        old.objectId!,
        source().stream,
        metadata,
        async () => {
          await target.initialize(createPackedWriter(sdk))
        }
      )
      expect(result).toMatchObject({ success: false, effect: 'unknown' })
      expect(target.overwrite).toBeUndefined()
      expect(deleteObject).not.toHaveBeenCalled()
    })
  })
  it('leaves the old object alone if a different object becomes current before deletion', async () => {
    await withTarget(async ({ target, sdk }) => {
      const old = await target.writeFile(
        '/Photos/Vacation/photo.bin',
        source().stream,
        metadata
      )
      const inspectExisting = vi
        .fn()
        .mockResolvedValueOnce([
          {
            path: '/Photos/Vacation/photo.bin',
            id: old.objectId!,
            size: 5,
            updatedAt: 2000,
            isCurrent: true
          }
        ])
        .mockResolvedValueOnce([
          {
            path: '/Photos/Vacation/photo.bin',
            id: old.objectId!,
            size: 5,
            updatedAt: 2000,
            isCurrent: true
          }
        ])
        .mockResolvedValueOnce([
          {
            path: '/Photos/Vacation/photo.bin',
            id: old.objectId!,
            size: 5,
            updatedAt: 2000,
            isCurrent: false
          },
          {
            path: '/Photos/Vacation/photo.bin',
            id: 'another-device',
            size: 5,
            updatedAt: 3000,
            isCurrent: true
          }
        ])
      const deleteObject = vi.fn(async () => {})
      await target.initialize({
        ...createPackedWriter(sdk),
        inspectExisting,
        deleteObject
      })
      const result = await target.overwrite!.uploadThenRemoveCurrent(
        '/Photos/Vacation/photo.bin',
        old.objectId!,
        source().stream,
        metadata,
        async () => {}
      )
      expect(result).toMatchObject({ success: false, effect: 'unknown' })
      expect(deleteObject).not.toHaveBeenCalled()
    })
  })
  it('stages a replacement without writing, then removes the old copy after the new one lands', async () => {
    await withTarget(async ({ target, sdk }) => {
      const old = await target.writeFile(
        '/Photos/Vacation/photo.bin',
        source().stream,
        metadata
      )
      const entries = [
        {
          path: '/Photos/Vacation/photo.bin',
          id: old.objectId!,
          size: 5,
          updatedAt: 2000,
          isCurrent: true
        }
      ]
      const inspectExisting = vi.fn(async () => entries)
      const deleteObject = vi.fn(async () => {})
      await target.initialize({
        ...createPackedWriter(sdk),
        inspectExisting,
        deleteObject
      })
      const staged = await target.overwrite!.stageReplacement!(
        '/Photos/Vacation/photo.bin',
        old.objectId!,
        metadata
      )
      // Nothing was written and nothing was deleted by the first half.
      expect(deleteObject).not.toHaveBeenCalled()
      if (!('metadata' in staged)) throw new Error('Expected staged metadata')
      // The new copy sorts after the version it replaces.
      expect(staged.metadata.updatedAt).toBeGreaterThan(2000)
      const removed = await target.overwrite!.removeReplaced!(
        '/Photos/Vacation/photo.bin',
        old.objectId!,
        'new-object'
      )
      expect(removed).toEqual({ ok: true })
      expect(deleteObject).toHaveBeenCalledExactlyOnceWith(old.objectId)
    })
  })
  it('refuses to stage a replacement whose reviewed file is no longer current', async () => {
    await withTarget(async ({ target, sdk }) => {
      const old = await target.writeFile(
        '/Photos/Vacation/photo.bin',
        source().stream,
        metadata
      )
      await target.initialize({
        ...createPackedWriter(sdk),
        inspectExisting: vi.fn(async () => [
          {
            path: '/Photos/Vacation/photo.bin',
            id: 'another-device',
            size: 5,
            updatedAt: 3000,
            isCurrent: true
          }
        ]),
        deleteObject: vi.fn(async () => {})
      })
      const staged = await target.overwrite!.stageReplacement!(
        '/Photos/Vacation/photo.bin',
        old.objectId!,
        metadata
      )
      expect(staged).toMatchObject({
        refused: expect.stringMatching(/Review it again/)
      })
    })
  })
  it('keeps the old object and reports it when the copy is current but the old one is gone', async () => {
    await withTarget(async ({ target, sdk }) => {
      const old = await target.writeFile(
        '/Photos/Vacation/photo.bin',
        source().stream,
        metadata
      )
      await target.initialize({
        ...createPackedWriter(sdk),
        // The reviewed object is no longer visible at all.
        inspectExisting: vi.fn(async () => []),
        deleteObject: vi.fn(async () => {})
      })
      const removed = await target.overwrite!.removeReplaced!(
        '/Photos/Vacation/photo.bin',
        old.objectId!,
        'new-object'
      )
      expect(removed).toMatchObject({
        error: expect.stringMatching(/no longer visible/)
      })
    })
  })
  it('deletes a replaced file through the session that reviewed it', async () => {
    const target = new SiaStorageWriter({ rails: () => 1 })
    const gates: (() => void)[] = []
    const gate = () =>
      new Promise<void>((resolve) => {
        gates.push(resolve)
      })
    const deleted: string[] = []
    const sdk = (label: string) => ({
      inspectExisting: vi.fn(async (paths: readonly string[]) =>
        paths.map((path) => ({
          path,
          id: 'reviewed',
          size: 1,
          updatedAt: 1,
          isCurrent: true
        }))
      ),
      deleteObject: vi.fn(async (id: string) => {
        deleted.push(`${label}:${id}`)
      }),
      writePacked: vi.fn(async () => {
        await gate()
        return { success: true as const, objectId: `${label}-object` }
      })
    })
    await target.initialize(sdk('reviewed'))
    const overwrite = target.overwrite!
    const write = () =>
      target.writeFile('/Photos/Vacation/photo.bin', source().stream, metadata)
    // Two copies hold and then queue for the single rail, and the removal joins
    // behind them: it inspects under the reviewed connection and then waits for a
    // permit to delete.
    const held = write()
    await Promise.resolve()
    const queued = write()
    await Promise.resolve()
    const removal = overwrite.removeReplaced!(
      '/Photos/Vacation/photo.bin',
      'reviewed',
      'reviewed'
    )
    await Promise.resolve()
    const behind = write()
    await Promise.resolve()
    gates[0]!()
    await delay()
    gates[1]!()
    await delay()
    // The connection is replaced while the deletion is still waiting for its rail.
    await target.initialize(sdk('reconnected'))
    gates[2]!()
    await Promise.all([held, queued, behind])
    expect(await removal).toEqual({ ok: true })
    // The reviewed object belongs to the connection that reviewed it.
    expect(deleted).toEqual(['reviewed:reviewed'])
  })
  it('does not repeat a deletion when its response is uncertain', async () => {
    await withTarget(async ({ target, sdk }) => {
      const old = await target.writeFile(
        '/Photos/Vacation/photo.bin',
        source().stream,
        metadata
      )
      const deleteObject = vi.fn(async () => {
        throw new Error('reply lost')
      })
      await target.initialize({
        ...createPackedWriter(sdk),
        inspectExisting: vi.fn(async () => [
          {
            path: '/Photos/Vacation/photo.bin',
            id: old.objectId!,
            size: 5,
            updatedAt: 2000,
            isCurrent: true
          }
        ]),
        deleteObject
      })
      const result = await target.overwrite!.uploadThenRemoveCurrent(
        '/Photos/Vacation/photo.bin',
        old.objectId!,
        source().stream,
        metadata,
        async () => {}
      )
      expect(result).toMatchObject({
        success: false,
        effect: 'unknown',
        retryable: false
      })
      expect(result.objectId).not.toBe(old.objectId)
      expect(deleteObject).toHaveBeenCalledTimes(1)
    })
  })
  it('queues a second copy behind the single rail the test gives it', async () => {
    let running = 0
    let peak = 0
    const ids: string[] = []
    const target = new SiaStorageWriter()
    await target.initialize({
      describe: vi.fn(async () => ({
        adapter: 'sia-storage',
        deployment: 'https://example.invalid',
        principal: 'account',
        namespace: 'app',
        root: 'objects',
        applicationId: 'app',
        credentialPublicId: 'credential'
      })),
      inspectExisting: vi.fn(async () => []),
      deleteObject: vi.fn(async () => {}),
      writePacked: async () => {
        if (running > 0)
          throw admissionRejected('A Sia operation is already in progress')
        running++
        peak = Math.max(peak, running)
        try {
          await delay(5)
          const objectId = `object-${ids.length + 1}`
          ids.push(objectId)
          return { success: true as const, objectId }
        } finally {
          running--
        }
      }
    })
    const paths = ['/a.bin', '/b.bin', '/c.bin', '/d.bin']
    const results = await Promise.all(
      paths.map((path) =>
        target.writeFile(path, source().stream, {
          ...metadata,
          name: path.slice(1)
        })
      )
    )
    expect(results.map((result) => result.success)).toEqual([
      true,
      true,
      true,
      true
    ])
    expect(peak).toBe(1)
    expect(ids).toHaveLength(4)
  })
  it('calls a refused write not committed instead of uncertain, because it never reached Sia', async () => {
    await withTarget(async ({ target, sdk }) => {
      vi.spyOn(sdk, 'uploadPacked').mockImplementation(() => {
        throw admissionRejected('A Sia operation is already in progress')
      })
      const result = await target.writeFile(
        '/Photos/Vacation/photo.bin',
        source().stream,
        metadata
      )
      expect(result).toMatchObject({
        success: false,
        effect: 'not-committed',
        retryable: true,
        error: expect.stringContaining('already in progress')
      })
      expect(result.acknowledgedObjectIds ?? []).toEqual([])
    })
  })
  it('reports a refused observation before a replacement as not committed', async () => {
    await withTarget(async ({ target, sdk }) => {
      const writePacked = vi.spyOn(sdk, 'uploadPacked')
      const old = await target.writeFile(
        '/Photos/Vacation/photo.bin',
        source().stream,
        metadata
      )
      const deleteObject = vi.fn(async () => {})
      await target.initialize({
        ...createPackedWriter(sdk),
        inspectExisting: vi.fn(async () => {
          throw admissionRejected('A Sia operation is already in progress')
        }),
        deleteObject
      })
      const result = await target.overwrite!.uploadThenRemoveCurrent(
        '/Photos/Vacation/photo.bin',
        old.objectId!,
        source().stream,
        metadata,
        async () => {
          throw new Error('nothing should be recorded')
        }
      )
      expect(result).toMatchObject({
        success: false,
        effect: 'not-committed',
        error: expect.stringContaining('not replaced')
      })
      expect(writePacked).toHaveBeenCalledTimes(1)
      expect(deleteObject).not.toHaveBeenCalled()
    })
  })
  it('packs several reviewed copies into one commit and receipts each one', async () => {
    await withTarget(async ({ target, sdk }) => {
      const packed = vi.spyOn(sdk, 'uploadPacked')
      const opened: string[] = []
      const payload = (byte: number) => {
        let sent = false
        return new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              if (sent) controller.close()
              else {
                sent = true
                controller.enqueue(Uint8Array.of(byte))
              }
            }
          },
          { highWaterMark: 0 }
        )
      }
      const results = await target.writeGroup!([
        {
          id: 'a',
          path: '/Photos/Vacation/a.bin',
          size: 1,
          metadata: {
            ...metadata,
            name: 'a.bin',
            size: 1 as FileMetadata['size']
          },
          open: async () => {
            opened.push('a')
            return payload(1)
          }
        },
        {
          id: 'b',
          path: '/Photos/Vacation/b.bin',
          size: 1,
          metadata: {
            ...metadata,
            name: 'b.bin',
            size: 1 as FileMetadata['size']
          },
          open: async () => {
            opened.push('b')
            return payload(2)
          }
        }
      ])
      // One upload, one finalize, two objects.
      expect(packed).toHaveBeenCalledTimes(1)
      expect(results.map((entry) => entry.result.success)).toEqual([true, true])
      expect(results.map((entry) => entry.result.path)).toEqual([
        '/Photos/Vacation/a.bin',
        '/Photos/Vacation/b.bin'
      ])
      const ids = results.map((entry) => entry.result.objectId)
      expect(new Set(ids).size).toBe(2)
      const hashes = results.map((entry) => entry.result.receipt?.contentHash)
      expect(new Set(hashes).size).toBe(2)
      expect(hashes.every((hash) => hash?.startsWith('sha256:'))).toBe(true)
      expect(opened).toEqual(['a', 'b'])
    })
  })
  it('opens a grouped source only when the packer reaches it', async () => {
    await withTarget(async ({ target }) => {
      const opened: string[] = []
      const failing = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(new Error('source unavailable'))
        }
      })
      const results = await target.writeGroup!([
        {
          id: 'a',
          path: '/Photos/Vacation/a.bin',
          size: 1,
          metadata: {
            ...metadata,
            name: 'a.bin',
            size: 1 as FileMetadata['size']
          },
          open: async () => {
            opened.push('a')
            return failing
          }
        },
        {
          id: 'b',
          path: '/Photos/Vacation/b.bin',
          size: 1,
          metadata: {
            ...metadata,
            name: 'b.bin',
            size: 1 as FileMetadata['size']
          },
          open: async () => {
            opened.push('b')
            return new ReadableStream<Uint8Array>(
              {
                pull(controller) {
                  controller.enqueue(Uint8Array.of(7))
                  controller.close()
                }
              },
              { highWaterMark: 0 }
            )
          }
        }
      ])
      expect(results[0]!.result).toMatchObject({
        success: false,
        effect: 'not-committed',
        retryable: true
      })
      // The second copy still commits, and is opened only after the first settles.
      expect(opened).toEqual(['a', 'b'])
      expect(results[1]!.result.success).toBe(true)
    })
  })
  it('cancels a source that was cancelled while it was still opening', async () => {
    let release!: (stream: ReadableStream<Uint8Array>) => void
    const opening = new Promise<ReadableStream<Uint8Array>>((resolve) => {
      release = resolve
    })
    const cancelled: string[] = []
    let reads = 0
    const uploaded = new Uint8Array()
    const target = new SiaStorageWriter()
    await target.initialize({
      inspectExisting: vi.fn(async () => []),
      deleteObject: vi.fn(async () => {}),
      writePacked: vi.fn(),
      writeGroup: async (writes) => {
        // One source, opened by the read and cancelled while that open is pending.
        const reader = writes[0]!.data.getReader()
        const pending = reader.read()
        await Promise.resolve()
        await reader.cancel('nobody wants this file').catch(() => {})
        await pending.catch(() => {})
        void uploaded
        return [
          {
            success: false as const,
            effect: 'not-committed' as const,
            retryable: true,
            acknowledgedObjectIds: [],
            error: 'cancelled'
          }
        ]
      }
    })
    const results = await target.writeGroup!([
      {
        id: 'a',
        path: '/Photos/Vacation/a.bin',
        size: 1,
        metadata: {
          ...metadata,
          name: 'a.bin',
          size: 1 as FileMetadata['size']
        },
        open: () => opening
      }
    ])
    release(
      new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            reads += 1
            controller.enqueue(Uint8Array.of(1))
          },
          cancel(reason) {
            cancelled.push(String(reason))
          }
        },
        // Nothing is read ahead: a pull here can only come from a reader.
        { highWaterMark: 0 }
      )
    )
    await delay()
    expect(results[0]!.result.success).toBe(false)
    // The stream that arrived after the cancellation is released without a read.
    expect(cancelled).toHaveLength(1)
    expect(reads).toBe(0)
  })
  it('holds only as many slab buffers as the device budget allows', async () => {
    // A slab is 120 MiB of shard buffers per in-flight upload, so this is a
    // memory decision: this library sets three, ahead of the SDK's wasm default.
    await withTarget(
      async ({ target, sdk }) => {
        const packed = vi.spyOn(sdk, 'uploadPacked')
        await target.writeFile(
          '/Photos/Vacation/photo.bin',
          source().stream,
          metadata
        )
        expect(packed).toHaveBeenCalledWith(
          expect.objectContaining({ maxBufferedSlabs: 4 })
        )
      },
      { uploadSlabs: () => 4 }
    )
  })
  it('refuses a commit limit it cannot read, before any work starts', async () => {
    // A limit that is not a finite number can never admit a caller, so the writer
    // refuses the call itself. That refusal happened here, before anything was
    // sent, and the row says so rather than blaming the destination.
    await withTarget(
      async ({ target }): Promise<void> => {
        const result = await target.writeFile(
          '/Photos/Vacation/photo.bin',
          source().stream,
          metadata
        )
        expect(result).toMatchObject({
          success: false,
          effect: 'not-committed',
          retryable: true,
          error: expect.stringMatching(/did not report how many writes/)
        })
      },
      { rails: () => Number.NaN }
    )
  })
  it('asks for one slab when the budget has room for nothing else', async () => {
    await withTarget(
      async ({ target, sdk }) => {
        const packed = vi.spyOn(sdk, 'uploadPacked')
        await target.writeFile(
          '/Photos/Vacation/photo.bin',
          source().stream,
          metadata
        )
        expect(packed).toHaveBeenCalledWith(
          expect.objectContaining({ maxBufferedSlabs: 1 })
        )
      },
      { uploadSlabs: () => 0 }
    )
  })
  it('consumes the original source and stores its bytes and application metadata', async () => {
    await withTarget(async ({ target, mock, run, sdk }) => {
      const packed = vi.spyOn(sdk, 'uploadPacked')
      const input = source()
      const result = await target.writeFile(
        'Photos/Vacation/photo.bin',
        input.stream,
        metadata
      )
      expect(result.success).toBe(true)
      expect(packed).toHaveBeenCalledWith({
        dataShards: 10,
        parityShards: 20,
        maxBufferedSlabs: 1
      })
      expect(input.eof).toBe(true)
      expect(result.objectId).toMatch(/^[0-9a-f]{64}$/)
      const reader = mock.reader({
        access: run.ownerAccess,
        as: mock.actor('verification')
      })
      try {
        const row = await reader.object(result.objectId!)
        const encoded = JSON.parse(new TextDecoder().decode(row.metadata))
        expect(result.receipt).toEqual({
          metadataId: encoded.id,
          contentHash: `sha256:${createHash('sha256')
            .update(Uint8Array.of(83, 105, 97, 0, 255))
            .digest('hex')}`
        })
        expect(encoded).toMatchObject({
          version: 1,
          kind: SelectionKind.File,
          name: 'photo.bin',
          directory: 'Photos/Vacation',
          size: 5,
          type: 'application/octet-stream',
          hash: `sha256:${createHash('sha256')
            .update(Uint8Array.of(83, 105, 97, 0, 255))
            .digest('hex')}`,
          createdAt: 1000,
          updatedAt: 2000,
          tags: [],
          trashedAt: null
        })
        expect([
          ...(await new Response(
            await reader.download({ id: result.objectId! })
          ).bytes())
        ]).toEqual([83, 105, 97, 0, 255])
      } finally {
        await reader.close()
      }
    })
  })

  for (const operation of [
    'packed-add',
    'packed-finalize',
    'metadata',
    'pin'
  ] as const) {
    it(`does not offer an automatic retry after ${operation} fails`, async () => {
      await withTarget(async ({ target, mock, actor }) => {
        mock.mutationFaults.fail(
          { actor, operation, stage: 'beforeCommit' },
          { code: 'unavailable', times: 1 }
        )
        const result = await target.writeFile(
          'photo.bin',
          source().stream,
          metadata
        )
        expect(result).toMatchObject({
          success: false,
          retryable: false,
          path: 'photo.bin'
        })
        expect(result.error).toBeTruthy()
      })
    })
  }

  it('retains the acknowledged object ID when a committed pin reply is lost', async () => {
    await withTarget(async ({ target, mock, run, actor }) => {
      mock.mutationFaults.loseReply({ actor, operation: 'pin' }, { times: 1 })
      const result = await target.writeFile(
        'photo.bin',
        source().stream,
        metadata
      )
      expect(result).toMatchObject({ success: false, retryable: false })
      expect(result.acknowledgedObjectIds).toHaveLength(1)
      const reader = mock.reader({
        access: run.ownerAccess,
        as: mock.actor('reconciliation')
      })
      try {
        expect(
          (await reader.object(result.acknowledgedObjectIds![0]!)).sizeBytes
        ).toBe(5)
      } finally {
        await reader.close()
      }
    })
  })

  it('rejects an unexpected empty or multiple-object finalization without reporting success', async () => {
    for (const count of [0, 2]) {
      const object = { id: () => 'known', updateMetadata() {} }
      const writer = createPackedWriter({
        uploadPacked: () => ({
          add: async () => 5n,
          finalize: async () => Array.from({ length: count }, () => object)
        }),
        updateObjectMetadata: async () => {},
        pinObject: async () => {}
      })
      const target = new SiaStorageWriter()
      // oxlint-disable-next-line no-await-in-loop
      await target.initialize(writer)
      // oxlint-disable-next-line no-await-in-loop
      const result = await target.writeFile(
        'photo.bin',
        source().stream,
        metadata
      )
      expect(result).toMatchObject({ success: false, retryable: false })
    }
  })

  it('rejects zero and unsafe numeric sizes before opening a write', async () => {
    await withTarget(async ({ target, mock }) => {
      for (const size of [0, -1, Number.MAX_SAFE_INTEGER + 1, NaN]) {
        // oxlint-disable-next-line no-await-in-loop
        await expect(
          target.writeFile('invalid.bin', source().stream, {
            ...metadata,
            size: size as FileMetadata['size']
          })
        ).resolves.toMatchObject({
          success: false,
          effect: 'not-committed',
          retryable: false,
          path: 'invalid.bin',
          error: expect.stringContaining('zero or invalid')
        })
      }
      expect(mock.history()).toEqual([])
    })
  })

  it('rejects an uninitialized destination', async () => {
    const target = new SiaStorageWriter()
    expect(
      await target.writeFile('photo.bin', source().stream, metadata)
    ).toMatchObject({ success: false, error: 'SDK not initialized' })
  })

  it('exposes the concrete application identity and writer factory', async () => {
    const target = new SiaStorageWriter()
    expect(siaStorageApplication.create()).toBeInstanceOf(SiaStorageWriter)
    expect(target.getAppMeta().id).toHaveLength(32)
  })
})

describe('encodeFileMetadata', () => {
  it('encodes the destination schema with an independent logical UUID', () => {
    const record = JSON.parse(
      new TextDecoder().decode(
        encodeFileMetadata({
          ...metadata,
          id: 'prepared',
          hash: `sha256:${'a'.repeat(64)}`
        })
      )
    )
    expect(record).toMatchObject({
      version: 1,
      kind: SelectionKind.File,
      name: 'photo.bin',
      size: 5,
      tags: [],
      trashedAt: null
    })
    expect(record.id).toBe('prepared')
  })
  it('encodes root explicitly', () => {
    const record = JSON.parse(
      new TextDecoder().decode(
        encodeFileMetadata({
          ...metadata,
          id: 'prepared',
          directory: '',
          hash: `sha256:${'a'.repeat(64)}`
        })
      )
    )
    expect(record.directory).toBe('')
    expect(record.hash).toBe(`sha256:${'a'.repeat(64)}`)
  })
})
