/** Previews are small and belong together: one block, not one per size. */
import { expect, it, vi } from 'vitest'
import type { FileMetadata } from '@sozos/contracts'
import { createPackedWriter } from '../writer'
import { SiaStorageWriter } from '..'
import { decodeFileMetadata } from './__fixtures__/sia-storage/fileMetadata'

const file: FileMetadata = {
  name: 'thumbnail-64.png',
  type: 'image/png',
  size: 5 as FileMetadata['size'],
  directory: 'Previews',
  createdAt: 1000,
  updatedAt: 1000
}
const bytes = () => new Blob([Uint8Array.of(137, 80, 78, 71, 1)]).stream()
const original = {
  metadataId: 'original-id',
  contentHash: `sha256:${'a'.repeat(64)}` as const
}

function fixture(options: { finalizeFails?: boolean } = {}) {
  let next = 0
  const published: { id: string; metadata: ArrayBuffer }[] = []
  const uploadPacked = vi.fn(() => {
    const objects: {
      id: () => string
      updateMetadata(value: Uint8Array): void
      metadata: ArrayBuffer
    }[] = []
    return {
      async add(stream: ReadableStream<Uint8Array>) {
        const data = new Uint8Array(await new Response(stream).arrayBuffer())
        const id = `object-${++next}`
        const object = {
          id: () => id,
          metadata: new ArrayBuffer(0),
          updateMetadata(value: Uint8Array) {
            object.metadata = Uint8Array.from(value).buffer
          }
        }
        objects.push(object)
        return data.byteLength
      },
      async finalize() {
        if (options.finalizeFails) throw new Error('seal failed')
        return objects
      }
    }
  })
  const target = new SiaStorageWriter()
  void target.initialize(
    createPackedWriter({
      uploadPacked,
      async updateObjectMetadata() {},
      async pinObject(object) {
        published.push({
          id: object.id(),
          metadata: (object as never as { metadata: ArrayBuffer }).metadata
        })
      }
    })
  )
  return { target, uploadPacked, published }
}

it('receipts the metadata id the committed object carries', async () => {
  const f = fixture()
  const outcomes = await f.target.writeThumbnails!([
    {
      id: 'photo:64',
      path: '/Previews/photo/64.png',
      size: 5,
      metadata: file,
      original,
      thumbSize: 64,
      open: async () => bytes()
    }
  ])
  const written = decodeFileMetadata(f.published[0]!.metadata)
  expect(outcomes[0]!.result.receipt?.metadataId).toBe(written.id)
})

it('writes the reviewed preview length, not the length its metadata claims', async () => {
  const f = fixture()
  const metadata = { ...file, size: 9 as FileMetadata['size'] }
  const outcomes = await f.target.writeThumbnails!([
    {
      id: 'photo:64',
      path: '/Previews/photo/64.png',
      size: 5,
      metadata,
      original,
      thumbSize: 64,
      open: async () => bytes()
    }
  ])
  // The stream is five bytes and the destination checks it against the draft.
  expect(outcomes[0]!.result.success).toBe(true)
  expect(decodeFileMetadata(f.published[0]!.metadata).size).toBe(5)
})

it('sends every size of one image in a single commit', async () => {
  const f = fixture()
  const outcomes = await f.target.writeThumbnails!([
    {
      id: 'photo:64',
      path: '/Previews/photo/64.png',
      size: 5,
      metadata: file,
      original,
      thumbSize: 64,
      open: async () => bytes()
    },
    {
      id: 'photo:512',
      path: '/Previews/photo/512.png',
      size: 5,
      metadata: file,
      original,
      thumbSize: 512,
      open: async () => bytes()
    }
  ])
  expect(f.uploadPacked).toHaveBeenCalledOnce()
  expect(
    outcomes.map((outcome) => [outcome.id, outcome.result.success])
  ).toEqual([
    ['photo:64', true],
    ['photo:512', true]
  ])
  expect(outcomes[0]!.result.receipt).toMatchObject({
    metadataId: expect.any(String),
    contentHash: expect.stringMatching(/^sha256:/)
  })
  // Each derivative is its own object describing the same original.
  expect(f.published).toHaveLength(2)
  const sizes = f.published.map((row) => decodeFileMetadata(row.metadata))
  expect(sizes.map((metadata) => metadata.kind)).toEqual(['thumb', 'thumb'])
  expect(sizes.map((metadata) => metadata.thumbForId)).toEqual([
    'original-id',
    'original-id'
  ])
  expect(
    sizes
      .map((metadata) => metadata.thumbSize)
      .sort((left, right) => Number(left) - Number(right))
  ).toEqual([64, 512])
})

it('fails the whole preview commit when it never sealed', async () => {
  const f = fixture({ finalizeFails: true })
  // One commit, one verdict: the caller reports a block, not N previews that
  // each "may have arrived".
  await expect(
    f.target.writeThumbnails!([
      {
        id: 'photo:64',
        path: '/Previews/photo/64.png',
        size: 5,
        metadata: file,
        original,
        thumbSize: 64,
        open: async () => bytes()
      },
      {
        id: 'photo:512',
        path: '/Previews/photo/512.png',
        size: 5,
        metadata: file,
        original,
        thumbSize: 512,
        open: async () => bytes()
      }
    ])
  ).rejects.toThrow('seal failed')
  expect(f.uploadPacked).toHaveBeenCalledOnce()
  expect(f.published).toHaveLength(0)
})

it('refuses a preview whose original has no committed identity', async () => {
  const f = fixture()
  const outcomes = await f.target.writeThumbnails!([
    {
      id: 'photo:64',
      path: '/Previews/photo/64.png',
      size: 5,
      metadata: file,
      original: { metadataId: '', contentHash: original.contentHash },
      thumbSize: 64,
      open: async () => bytes()
    }
  ])
  expect(outcomes[0]!.result).toMatchObject({
    success: false,
    effect: 'not-committed',
    error: 'Missing committed original identity'
  })
  expect(f.uploadPacked).not.toHaveBeenCalled()
})
