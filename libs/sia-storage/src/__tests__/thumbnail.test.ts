import { expect, it, vi } from 'vitest'
import type { FileMetadata } from '@sozos/contracts'
import { createPackedWriter } from '../writer'
import { SiaStorageWriter } from '..'
import {
  decodeFileMetadata,
  hasCompleteThumbnailMetadata
} from './__fixtures__/sia-storage/fileMetadata'

const file: FileMetadata = {
  name: 'photo.png',
  type: 'image/png',
  size: 5 as FileMetadata['size'],
  directory: '',
  createdAt: 1000,
  updatedAt: 1000
}
const bytes = () => new Blob([Uint8Array.of(137, 80, 78, 71, 1)]).stream()

function fixture() {
  let next = 0
  let failSize: number | undefined
  const published = new Map<
    string,
    { data: Uint8Array; metadata: ArrayBuffer }
  >()
  const upload = vi.fn(() => {
    let data = new Uint8Array()
    return {
      async add(stream: ReadableStream<Uint8Array>) {
        data = new Uint8Array(await new Response(stream).arrayBuffer())
        return data.byteLength
      },
      async finalize() {
        const id = `object-${++next}`
        let metadata = new ArrayBuffer(0)
        return [
          {
            id: () => id,
            updateMetadata(value: Uint8Array) {
              metadata = Uint8Array.from(value).buffer
            },
            values: () => ({ data, metadata })
          }
        ]
      }
    }
  })
  const target = new SiaStorageWriter()
  void target.initialize(
    createPackedWriter({
      uploadPacked: upload,
      async updateObjectMetadata() {},
      async pinObject(object) {
        const value = object.values()
        if (
          failSize !== undefined &&
          JSON.parse(new TextDecoder().decode(value.metadata)).thumbSize ===
            failSize
        )
          throw new Error('thumbnail pin acknowledgement lost')
        published.set(object.id(), value)
      }
    })
  )
  return {
    target,
    upload,
    published,
    failThumbnail(size: number) {
      failSize = size
    }
  }
}

it('keeps the original visible without derivatives and a 64-only partial set separate from 512', async () => {
  const f = fixture()
  const original = await f.target.writeFile('photo.png', bytes(), file)
  expect(original).toMatchObject({
    success: true,
    receipt: {
      metadataId: expect.any(String),
      contentHash: expect.stringMatching(/^sha256:/)
    }
  })
  const originalMetadata = decodeFileMetadata(
    f.published.get(original.objectId!)!.metadata
  )
  expect(originalMetadata.kind).toBe('file')
  expect(
    [...f.published.values()].filter((row) =>
      hasCompleteThumbnailMetadata(decodeFileMetadata(row.metadata))
    )
  ).toHaveLength(0)

  const parent = original.receipt!
  const first = await f.target.writeThumbnail(
    'photo/64.png',
    bytes(),
    file,
    parent,
    64
  )
  expect(first).toMatchObject({ success: true })
  const thumb = decodeFileMetadata(f.published.get(first.objectId!)!.metadata)
  expect(hasCompleteThumbnailMetadata(thumb)).toBe(true)
  expect(thumb).toMatchObject({
    kind: 'thumb',
    thumbForId: parent.metadataId,
    thumbSize: 64,
    size: 5,
    type: 'image/png'
  })
  expect(f.published.has(original.objectId!)).toBe(true)
  expect(
    [...f.published.values()]
      .filter((row) =>
        hasCompleteThumbnailMetadata(decodeFileMetadata(row.metadata))
      )
      .map((row) => decodeFileMetadata(row.metadata).thumbSize)
  ).toEqual([64])

  f.failThumbnail(512)
  const second = await f.target.writeThumbnail(
    'photo/512.png',
    bytes(),
    file,
    parent,
    512
  )
  expect(second).toMatchObject({
    success: false,
    retryable: false,
    error: 'thumbnail pin acknowledgement lost'
  })
  expect(f.published.has(original.objectId!)).toBe(true)
  expect(
    [...f.published.values()]
      .filter((row) =>
        hasCompleteThumbnailMetadata(decodeFileMetadata(row.metadata))
      )
      .map((row) => decodeFileMetadata(row.metadata).thumbSize)
  ).toEqual([64])
})

it('refuses missing original identity and incomplete derivative metadata before SDK upload', async () => {
  const f = fixture()
  await expect(
    f.target.writeThumbnail(
      'bad',
      bytes(),
      file,
      {
        metadataId: '',
        contentHash: `sha256:${'a'.repeat(64)}`
      },
      64
    )
  ).resolves.toMatchObject({ success: false, effect: 'not-committed' })
  await expect(
    f.target.writeThumbnail(
      'bad',
      bytes(),
      { ...file, updatedAt: 0 },
      {
        metadataId: 'original',
        contentHash: `sha256:${'a'.repeat(64)}`
      },
      512
    )
  ).resolves.toMatchObject({ success: false, effect: 'not-committed' })
  expect(f.upload).not.toHaveBeenCalled()
})
