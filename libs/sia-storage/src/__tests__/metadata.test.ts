import { SelectionKind } from '@sozos/contracts'
import { expect, it } from 'vitest'
import { assertSiaMetadataDraft, encodeFileMetadata } from '../metadata'
import type { ByteSize, PackedMetadataDraft } from '@sozos/contracts'

const hash: `sha256:${string}` = `sha256:${'a'.repeat(64)}`
const file: PackedMetadataDraft = {
  id: 'metadata-1',
  name: 'clip.mp4',
  type: 'video/mp4',
  size: 10 as ByteSize,
  directory: '/Photos',
  createdAt: 1,
  updatedAt: 2
}

it('refuses a draft the destination cannot place', () => {
  const bad: [string, Partial<PackedMetadataDraft>][] = [
    ['empty id', { id: ' ' }],
    ['empty name', { name: '' }],
    ['empty type', { type: '' }],
    ['zero size', { size: 0 as ByteSize }],
    ['negative size', { size: -1 as ByteSize }],
    ['fractional size', { size: 1.5 as ByteSize }],
    ['missing createdAt', { createdAt: 0 }],
    ['non-finite updatedAt', { updatedAt: Number.NaN }]
  ]
  // The inventory reader refuses a name with a slash, and a metadata record it
  // refuses makes the object unreadable for every later scan of the account.
  bad.push(['slash in name', { name: 'Photos/clip.mp4' }])
  for (const [label, patch] of bad) {
    const draft = { ...file, ...patch } as PackedMetadataDraft
    expect(() => assertSiaMetadataDraft(draft), label).toThrow(
      'Incomplete Sia Storage metadata'
    )
  }
})

it('requires a preview to name its original and one of two sizes', () => {
  const thumb = {
    ...file,
    kind: 'thumb' as const,
    thumbForId: 'original-1',
    thumbSize: 64 as const
  }
  expect(() => assertSiaMetadataDraft(thumb)).not.toThrow()
  expect(() => assertSiaMetadataDraft({ ...thumb, thumbForId: ' ' })).toThrow(
    'Invalid Sia Storage thumbnail relationship'
  )
  for (const thumbSize of [32, 128]) {
    expect(() =>
      assertSiaMetadataDraft({ ...thumb, thumbSize: thumbSize as 64 | 512 })
    ).toThrow('Invalid Sia Storage thumbnail relationship')
  }
})

it('encodes the app schema, with a preview that carries no directory', () => {
  const encoded = encodeFileMetadata({ ...file, hash })
  expect(JSON.parse(new TextDecoder().decode(encoded))).toEqual({
    version: 1,
    id: 'metadata-1',
    name: 'clip.mp4',
    type: 'video/mp4',
    size: 10 as ByteSize,
    hash,
    createdAt: 1,
    updatedAt: 2,
    kind: SelectionKind.File,
    directory: '/Photos',
    tags: [],
    trashedAt: null
  })

  const thumb = encodeFileMetadata({
    ...file,
    hash,
    kind: 'thumb',
    thumbForId: 'original-1',
    thumbSize: 512
  })
  const value = JSON.parse(new TextDecoder().decode(thumb))
  expect(value).toMatchObject({
    kind: 'thumb',
    thumbForId: 'original-1',
    thumbSize: 512
  })
  // A derivative has no place in the library tree of its own.
  expect(value.directory).toBeUndefined()
})

it('writes an empty directory rather than omitting it, so the app has one shape', () => {
  const encoded = encodeFileMetadata({ ...file, directory: '', hash })
  expect(JSON.parse(new TextDecoder().decode(encoded)).directory).toBe('')
})

it('refuses to encode a draft it would not have admitted', () => {
  expect(() =>
    encodeFileMetadata({ ...file, hash, size: 0 as ByteSize })
  ).toThrow('Incomplete Sia Storage metadata')
})
