import { describe, expect, it } from 'vitest'
import { droppedEntries, treeOfDrop, treeOfInput } from '@/lib/local-pick'

function picked(relative: string, bytes = 'x') {
  const name = relative.slice(relative.lastIndexOf('/') + 1)
  const file = new File([bytes], name)
  Object.defineProperty(file, 'webkitRelativePath', { value: relative })
  return file
}

function directoryEntry(fullPath: string, children: unknown[]) {
  return {
    name: fullPath.slice(fullPath.lastIndexOf('/') + 1),
    fullPath,
    isDirectory: true,
    isFile: false,
    file: () => {
      throw new Error('a directory has no bytes')
    },
    createReader: () => {
      let sent = false
      return {
        readEntries(ok: (entries: unknown[]) => void) {
          ok(sent ? [] : children)
          sent = true
        }
      }
    }
  }
}

function fileEntry(fullPath: string, bytes = 'x') {
  return {
    name: fullPath.slice(fullPath.lastIndexOf('/') + 1),
    fullPath,
    isDirectory: false,
    isFile: true,
    file: (ok: (value: File) => void) => ok(new File([bytes], 'x')),
    createReader: () => {
      throw new Error('a file is not a directory')
    }
  }
}

describe('reading what a person pointed at', () => {
  it('takes a file input’s relative paths as the reviewed paths', () => {
    const tree = treeOfInput([
      picked('Photos/2024/a.jpg'),
      picked('Photos/b.jpg')
    ])
    expect([...tree.files.keys()].sort()).toEqual([
      '/Photos/2024/a.jpg',
      '/Photos/b.jpg'
    ])
  })

  it('walks the folders a drop describes', async () => {
    const tree = await treeOfDrop({
      items: [
        {
          webkitGetAsEntry: () =>
            directoryEntry('/Photos', [fileEntry('/Photos/a.jpg')])
        }
      ]
    })
    expect([...tree.files.keys()]).toEqual(['/Photos/a.jpg'])
    expect([...tree.folders].sort()).toEqual(['/', '/Photos'])
  })

  it('reads a drop of plain files when the browser exposes no entry', async () => {
    const tree = await treeOfDrop({ files: [picked('loose.txt')] })
    expect([...tree.files.keys()]).toEqual(['/loose.txt'])
  })

  it('ignores an item the browser declines to describe', () => {
    expect(
      droppedEntries({ items: [{ webkitGetAsEntry: () => null }] })
    ).toEqual([])
  })
})
