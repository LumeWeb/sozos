import { describe, expect, it, vi } from 'vitest'
import type { PickRequest } from '@sozos/cloud'
import { treeOfPicked } from '@sozos/local-files'
import {
  addToSelection,
  PickAddState,
  PickReadState,
  readDrop,
  readPick,
  PICK_STOPPED
} from '@/lib/pick-selection'

const request: PickRequest = {
  targets: 'both',
  multiple: true,
  label: 'Choose files',
  description: 'Pick the files to copy.'
}

function picked(name: string, body = 'a'): File {
  const file = new File([body], name)
  Object.defineProperty(file, 'webkitRelativePath', {
    value: `Synthetic Folder/${name}`
  })
  return file
}

const tree = (names: string[]) => treeOfPicked(names.map((n) => picked(n)))

describe('what a pick answers', () => {
  it('says nothing about a dismissed picker', async () => {
    const pick = vi.fn(async () => null)
    expect(await readPick(pick, request, false)).toEqual({
      at: PickReadState.Dismissed
    })
  })

  it('says that a picked folder held nothing, because the person chose it', async () => {
    const pick = vi.fn(async () => [])
    expect(await readPick(pick, request, true)).toEqual({
      at: PickReadState.Empty,
      problem: 'Nothing that can be copied was in that pick.'
    })
  })

  it('reads the files a picker answered with', async () => {
    const pick = vi.fn(async () => [picked('a.txt')])
    const read = await readPick(pick, request, false)
    expect(read.at).toBe(PickReadState.Ready)
    if (read.at !== PickReadState.Ready) throw new Error('unreachable')
    expect([...read.tree.files.keys()]).toEqual(['/Synthetic Folder/a.txt'])
  })

  it('reports a picker that failed in its own words', async () => {
    const pick = vi.fn(async () => {
      throw new Error('The picker closed badly.')
    })
    expect(await readPick(pick, request, false)).toEqual({
      at: PickReadState.Empty,
      problem: 'The picker closed badly.'
    })
  })
})

describe('what a drop answers', () => {
  it('says that a drop carried nothing to copy', async () => {
    expect(await readDrop({ files: [] })).toEqual({
      at: PickReadState.Empty,
      problem: 'Nothing that can be copied was dropped.'
    })
  })

  it('reads the files a drop carried', async () => {
    const read = await readDrop({ files: [picked('a.txt')] })
    expect(read.at).toBe(PickReadState.Ready)
  })

  it('names the path two dropped files both claim', async () => {
    const claimed = (body: string) =>
      Object.assign(new File([body], 'a.txt'), {
        webkitRelativePath: 'Folder/a.txt'
      })
    // Same path, different bytes: the size is what tells them apart.
    const read = await readDrop({ files: [claimed('a'), claimed('bb')] })
    expect(read.at).toBe(PickReadState.Empty)
    if (read.at !== PickReadState.Empty) throw new Error('unreachable')
    expect(read.problem).toBe(
      'Two different files were picked for /Folder/a.txt. Pick one of them and try again.'
    )
  })
})

describe('what adding to a selection answers', () => {
  it('keeps both picks, one path each', () => {
    const added = addToSelection(tree(['a.txt']), tree(['b.txt']))
    expect(added.at).toBe(PickAddState.Added)
    if (added.at !== PickAddState.Added) throw new Error('unreachable')
    expect([...added.selection.files.keys()].sort()).toEqual([
      '/Synthetic Folder/a.txt',
      '/Synthetic Folder/b.txt'
    ])
  })

  it('answers with a different tree so a second pick is visible as state', () => {
    const held = tree(['a.txt'])
    const added = addToSelection(held, tree(['b.txt']))
    if (added.at !== PickAddState.Added) throw new Error('unreachable')
    expect(added.selection).not.toBe(held)
  })

  it('refuses a path two different files claim, naming it', () => {
    const held = treeOfPicked([picked('a.txt', 'aaaa')])
    const added = addToSelection(held, treeOfPicked([picked('a.txt', 'bb')]))
    expect(added).toEqual({
      at: PickAddState.Refused,
      problem:
        'Two different files were picked for /Synthetic Folder/a.txt. Pick one of them and try again.'
    })
  })

  it('takes the first pick when nothing is held', () => {
    const added = addToSelection(null, tree(['a.txt']))
    if (added.at !== PickAddState.Added) throw new Error('unreachable')
    expect([...added.selection.files.keys()]).toEqual([
      '/Synthetic Folder/a.txt'
    ])
  })
})

it('says a reading was stopped, rather than that the drop held nothing', async () => {
  const stop = new AbortController()
  stop.abort()
  const read = await readDrop(
    {
      items: [
        {
          webkitGetAsEntry: () => ({
            name: 'Big',
            fullPath: '/Big',
            isDirectory: true,
            isFile: false,
            file: () => Promise.reject(new Error('a folder has no bytes')),
            createReader: () => ({
              readEntries: (ok: (entries: unknown[]) => void) =>
                ok([
                  {
                    name: 'a',
                    fullPath: '/Big/a',
                    isDirectory: false,
                    isFile: true
                  }
                ])
            })
          })
        }
      ]
    },
    { signal: stop.signal }
  )
  // A person who stopped the reading knows nothing arrived because they stopped it;
  // telling them the drop held nothing describes a different event.
  expect(read).toEqual({
    at: PickReadState.Empty,
    problem: PICK_STOPPED
  })
})
