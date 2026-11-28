import { expect, it } from 'vitest'
import { isFolder } from '../resource'
import type { FileResource, FolderResource } from '../resource'

/**
 * The one field that tells the two entries apart.
 *
 * A folder is the entry a source reports without a size, and every provider in
 * this repo builds its listings that way. The predicate is what lets a reader
 * narrow the union without a cast, so it is pinned on the field itself.
 */

const file: FileResource = {
  id: 'file',
  name: 'a.bin',
  path: '/folder-0/a.bin',
  size: 2048 as FileResource['size'],
  modifiedTime: null,
  mimeType: 'application/octet-stream',
  parentId: 'folder-0'
}

const folder: FolderResource = {
  id: 'folder-0',
  name: 'folder-0',
  path: '/folder-0',
  parentId: 'root'
}

it('reads an entry without a size as a folder', () => {
  expect(isFolder(folder)).toBe(true)
})

it('reads an entry with a size as a file', () => {
  expect(isFolder(file)).toBe(false)
})
