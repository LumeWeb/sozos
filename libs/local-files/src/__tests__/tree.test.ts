import { describe, expect, it } from 'vitest'
import { addFile, addFolder, emptyTree, parentPath, removeRoot } from '../tree'

function picked(name: string, size: number, lastModified = 1_700_000_000_000) {
  return {
    name,
    size,
    lastModified,
    type: 'image/jpeg',
    stream: () => new ReadableStream(),
    slice: () => new Blob()
  }
}

describe('a selection indexed by path', () => {
  it('keeps one file when the same folder is picked twice', () => {
    const tree = emptyTree()
    addFile(tree, '/Photos/a.jpg', picked('a.jpg', 10))
    addFile(tree, '/Photos/a.jpg', picked('a.jpg', 10))
    expect([...tree.files.keys()]).toEqual(['/Photos/a.jpg'])
  })

  it('refuses two different files that resolve to one path, and names it', () => {
    const tree = emptyTree()
    addFile(tree, '/Photos/a.jpg', picked('a.jpg', 10))
    expect(() => addFile(tree, '/Photos/a.jpg', picked('a.jpg', 20))).toThrow(
      /Two different files were picked for \/Photos\/a\.jpg/
    )
    expect(tree.files.get('/Photos/a.jpg')?.size).toBe(10)
  })

  it('refuses a same-size file whose modification time differs', () => {
    const tree = emptyTree()
    addFile(tree, '/a.txt', picked('a.txt', 10, 1))
    expect(() => addFile(tree, '/a.txt', picked('a.txt', 10, 2))).toThrow(
      /Two different files/
    )
  })

  it('records every folder above a file, so a listing can answer for it', () => {
    const tree = emptyTree()
    addFile(tree, '/a/b/c.txt', picked('c.txt', 1))
    expect([...tree.folders].sort()).toEqual(['/', '/a', '/a/b'])
    expect([...tree.roots]).toEqual(['a'])
  })

  it('keeps a folder that holds nothing', () => {
    const tree = emptyTree()
    addFolder(tree, '/Empty/Inside')
    expect([...tree.folders].sort()).toEqual(['/', '/Empty', '/Empty/Inside'])
  })

  it('reads the folder a top-level entry sits in as the root', () => {
    expect(parentPath('/a.txt')).toBe('/')
    expect(parentPath('/a/b.txt')).toBe('/a')
  })
})

describe('removeRoot', () => {
  it('takes one picked entry out and leaves the other', () => {
    const tree = emptyTree()
    addFile(tree, '/Photos/a.jpg', picked('a.jpg', 1))
    addFile(tree, '/Archive/b.jpg', picked('b.jpg', 2))
    addFolder(tree, '/Archive')
    tree.roots.add('Photos')
    tree.roots.add('Archive')
    const left = removeRoot(tree, 'Photos')
    expect([...left.files.keys()]).toEqual(['/Archive/b.jpg'])
    expect([...left.roots]).toEqual(['Archive'])
  })

  it('takes the folders under the entry and leaves the root it was listed from', () => {
    const tree = emptyTree()
    addFile(tree, '/Photos/2024/b.jpg', picked('b.jpg', 2))
    addFile(tree, '/README.md', picked('README.md', 3))
    const left = removeRoot(tree, 'Photos')
    expect(left.folders.has('/Photos/2024')).toBe(false)
    expect(left.folders.has('/')).toBe(true)
    expect([...left.files.keys()]).toEqual(['/README.md'])
  })

  it('leaves the selection it was given alone', () => {
    const tree = emptyTree()
    addFile(tree, '/Photos/a.jpg', picked('a.jpg', 1))
    removeRoot(tree, 'Photos')
    expect([...tree.files.keys()]).toEqual(['/Photos/a.jpg'])
  })
})
