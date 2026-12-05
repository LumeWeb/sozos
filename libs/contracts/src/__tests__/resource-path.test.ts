import { expect, it } from 'vitest'
import {
  checkListingChild,
  currentAncestorPath,
  reviewedChildPath
} from '../resource-path'

for (const directory of ['../outside', '/absolute', 'a//b', 'a/./b', 'a\\b'])
  it(`refuses ambiguous reviewed ancestry ${directory}`, () => {
    expect(() => reviewedChildPath(directory, 'name')).toThrow('ambiguous')
  })

for (const name of ['', '..', '.', 'a/b', 'a\\b', 'a\u0000b'])
  it(`refuses ambiguous source basename ${JSON.stringify(name)}`, () => {
    expect(() => reviewedChildPath('nested', name)).toThrow('ambiguous')
  })

it('keeps selected-root paths explicit without provider-prefix interpretation', () => {
  expect(reviewedChildPath('', 'same.bin')).toBe('/same.bin')
  expect(reviewedChildPath('left/nested', 'same.bin')).toBe(
    '/left/nested/same.bin'
  )
  expect(reviewedChildPath('right/nested', 'same.bin')).toBe(
    '/right/nested/same.bin'
  )
})

it('refuses a listing that reports the folder as its own child', () => {
  expect(() =>
    checkListingChild(
      { id: 'folder', name: 'a', path: '/a' },
      'folder',
      new Set(),
      new Set()
    )
  ).toThrow('cyclic')
})

it('refuses two children that claim one id or one path', () => {
  const ids = new Set<string>()
  const paths = new Set<string>()
  checkListingChild({ id: 'one', name: 'a', path: '/a' }, 'root', ids, paths)
  expect(() =>
    checkListingChild({ id: 'one', name: 'b', path: '/b' }, 'root', ids, paths)
  ).toThrow('ambiguous')
  expect(() =>
    checkListingChild({ id: 'two', name: 'a', path: '/a' }, 'root', ids, paths)
  ).toThrow('ambiguous')
})

for (const name of ['', 'a/b'])
  it(`rejects an ambiguous current ancestor name ${JSON.stringify(name)}`, async () => {
    await expect(
      currentAncestorPath(
        { id: 'file', name: 'a', parentId: 'parent' },
        'selected',
        async () => ({
          id: 'parent',
          name,
          parentId: 'selected'
        })
      )
    ).rejects.toThrow('ambiguous')
  })

it('rejects cycles and paths that cannot reach the reviewed root', async () => {
  await expect(
    currentAncestorPath(
      { id: 'file', name: 'a', parentId: 'parent' },
      'selected',
      async () => ({
        id: 'parent',
        name: 'folder',
        parentId: 'parent'
      })
    )
  ).rejects.toThrow('cyclic')
  await expect(
    currentAncestorPath(
      { id: 'file', name: 'a', parentId: '' },
      'selected',
      async () => {
        throw new Error('must not read')
      }
    )
  ).rejects.toThrow('outside')
})

it('builds the reviewed path from live ancestry, not from a saved one', async () => {
  const folders: Record<
    string,
    { id: string; name: string; parentId: string }
  > = {
    photos: { id: 'photos', name: 'Photos', parentId: 'selected' }
  }
  await expect(
    currentAncestorPath(
      { id: 'file', name: 'trip.jpg', parentId: 'photos' },
      'selected',
      async (id) => {
        const folder = folders[id]
        if (!folder) throw new Error('must not read')
        return folder
      }
    )
  ).resolves.toBe('/Photos/trip.jpg')
})
