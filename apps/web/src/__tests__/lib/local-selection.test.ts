import { describe, expect, it } from 'vitest'
import { treeOfPicked, type LocalTree } from '@sozos/local-files'
import { mergeSelection } from '@/lib/local-selection'

function picked(relative: string, bytes: string, time = 1_700_000_000_000) {
  const name = relative.slice(relative.lastIndexOf('/') + 1)
  const file = new File([bytes], name, { lastModified: time })
  Object.defineProperty(file, 'webkitRelativePath', { value: relative })
  return file
}

function tree(...files: File[]): LocalTree {
  return treeOfPicked(files)
}

describe('adding one pick to another', () => {
  it('holds the files of every pick under one root', () => {
    const merged = mergeSelection(
      tree(picked('Photos/a.jpg', 'a')),
      tree(picked('Photos/2024/b.jpg', 'b'))
    )
    expect([...merged.files.keys()].sort()).toEqual([
      '/Photos/2024/b.jpg',
      '/Photos/a.jpg'
    ])
    expect(merged.roots.has('Photos')).toBe(true)
  })

  it('keeps one row when the same folder is added twice', () => {
    const first = tree(picked('Photos/a.jpg', 'a'))
    const merged = mergeSelection(first, tree(picked('Photos/a.jpg', 'a')))
    expect([...merged.files.keys()]).toEqual(['/Photos/a.jpg'])
    expect(merged.files.get('/Photos/a.jpg')?.size).toBe(1)
  })

  it('refuses a path two different files both claim, and names it', () => {
    const first = tree(picked('Photos/a.jpg', 'a'))
    expect(() =>
      mergeSelection(first, tree(picked('Photos/a.jpg', 'bb')))
    ).toThrow(/Two different files were picked for \/Photos\/a\.jpg/)
  })

  it('answers with a new tree, so a caller keeping it as state sees the change', () => {
    const first = tree(picked('Photos/a.jpg', 'a'))
    const merged = mergeSelection(first, tree(picked('Photos/b.jpg', 'b')))
    expect(merged).not.toBe(first)
    expect([...first.files.keys()]).toEqual(['/Photos/a.jpg'])
    expect([...merged.files.keys()].sort()).toEqual([
      '/Photos/a.jpg',
      '/Photos/b.jpg'
    ])
  })

  it('leaves the selection it was given alone when a merge is refused', () => {
    const first = tree(picked('Photos/a.jpg', 'a'))
    expect(() =>
      mergeSelection(first, tree(picked('Photos/a.jpg', 'bb')))
    ).toThrow()
    expect([...first.files.keys()]).toEqual(['/Photos/a.jpg'])
  })
})
