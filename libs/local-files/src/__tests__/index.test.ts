import { describe, expect, it } from 'vitest'
import {
  LOCAL_FILES_NAME,
  LocalFilesReader,
  localFilesPlugin,
  treeOfPicked
} from '../index'
import { MAX_FILES } from '../walk'
import type { ResourceEntry } from '@sozos/contracts'

function picked(relative: string, bytes = 'hello', time = 1_700_000_000_000) {
  const name = relative.slice(relative.lastIndexOf('/') + 1)
  const file = new File([bytes], name, { lastModified: time })
  Object.defineProperty(file, 'webkitRelativePath', { value: relative })
  return file
}

async function list(reader: LocalFilesReader, folder: string) {
  const entries: ResourceEntry[] = []
  for await (const entry of reader.listFolder(folder)) entries.push(entry)
  return entries
}

describe('a source on this computer', () => {
  it('lists a folder in path order and names each child for review', async () => {
    const reader = new LocalFilesReader(
      treeOfPicked([
        picked('Photos/b.jpg'),
        picked('Photos/a.jpg'),
        picked('Photos/2024/c.jpg')
      ])
    )
    const entries = await list(reader, '/Photos')
    expect(entries.map((entry) => entry.path)).toEqual([
      '/Photos/2024',
      '/Photos/a.jpg',
      '/Photos/b.jpg'
    ])
    expect(entries[0]).toMatchObject({ id: '/Photos/2024', name: '2024' })
  })

  it('reports the size the file has, and the revision a re-read compares', async () => {
    const reader = new LocalFilesReader(
      treeOfPicked([picked('Photos/a.jpg', 'hello')])
    )
    expect(await reader.getMetadata('/Photos/a.jpg')).toMatchObject({
      name: 'a.jpg',
      path: '/Photos/a.jpg',
      size: 5,
      modifiedTime: 1_700_000_000_000,
      revision: '5:1700000000000',
      parentId: '/Photos'
    })
  })

  it('reads a range without reading the whole file', async () => {
    const reader = new LocalFilesReader(
      treeOfPicked([picked('a.txt', 'abcdef')])
    )
    const stream = await reader.readFile('/a.txt', { start: 1, end: 3 })
    expect(await new Response(stream).text()).toBe('bcd')
  })

  it('refuses a file that changed since the review, and says where', async () => {
    const reader = new LocalFilesReader(
      treeOfPicked([picked('a.txt', 'abcdef')])
    )
    await expect(
      reader.readFile('/a.txt', undefined, undefined, { revision: '6:1' })
    ).rejects.toThrow(/changed on this computer since the review/)
  })

  it('refuses a path the pick never indexed', async () => {
    const reader = new LocalFilesReader(treeOfPicked([picked('a.txt')]))
    await expect(reader.getMetadata('/b.txt')).rejects.toThrow(
      /No file was picked/
    )
  })

  it('reports a name the review cannot address instead of failing the folder', async () => {
    const reader = new LocalFilesReader(
      treeOfPicked([picked('Photos/a\\b.txt'), picked('Photos/ok.txt')])
    )
    const unsupported: string[] = []
    const entries: ResourceEntry[] = []
    for await (const entry of reader.listFolder('/Photos', '', (message) =>
      unsupported.push(message)
    ))
      entries.push(entry)
    expect(entries.map((entry) => entry.name)).toEqual(['ok.txt'])
    expect(unsupported).toHaveLength(1)
    expect(unsupported[0]).toMatch(/a\\b\.txt/)
  })

  it('answers a folder from an index of its children rather than rescanning', async () => {
    const reader = new LocalFilesReader(
      treeOfPicked([
        picked('Photos/a.jpg'),
        picked('Music/b.mp3'),
        picked('Photos/2024/c.jpg')
      ])
    )
    const photos = await list(reader, '/Photos')
    expect(photos.map((entry) => entry.name)).toEqual(['2024', 'a.jpg'])
    const music = await list(reader, '/Music')
    expect(music.map((entry) => entry.name)).toEqual(['b.mp3'])
  })

  it('lists the whole pick under the root the review starts from', async () => {
    const reader = new LocalFilesReader(
      treeOfPicked([picked('Photos/a.jpg'), picked('loose.txt')])
    )
    const entries = await list(reader, 'root')
    expect(entries.map((entry) => entry.path)).toEqual([
      '/Photos',
      '/loose.txt'
    ])
    expect(entries.map((entry) => entry.parentId)).toEqual(['root', 'root'])
  })

  it('names the root as the parent of a file that sits at the top', async () => {
    const reader = new LocalFilesReader(treeOfPicked([picked('loose.txt')]))
    expect((await reader.getMetadata('/loose.txt')).parentId).toBe('root')
  })

  it('reads only what the pick admits, and says how much it left', () => {
    const files = Array.from({ length: MAX_FILES + 3 }, (_, index) => {
      const file = {
        name: `f${index}.txt`,
        size: 1,
        lastModified: 1,
        type: '',
        stream: () => new ReadableStream(),
        slice: () => new Blob()
      }
      Object.defineProperty(file, 'webkitRelativePath', {
        value: `Many/f${index}.txt`
      })
      return file as unknown as File
    })
    const tree = treeOfPicked(files)
    expect(tree.files.size).toBe(MAX_FILES)
    expect(tree.files.has('/Many/f0.txt')).toBe(true)
    expect(tree.files.has(`/Many/f${MAX_FILES + 2}.txt`)).toBe(false)
  })

  it('declares a pick, and stores nothing between reloads', () => {
    expect(localFilesPlugin.name).toBe(LOCAL_FILES_NAME)
    expect(localFilesPlugin.ephemeral).toBe(true)
    expect(
      localFilesPlugin.signIn({
        origin: 'https://x',
        variable: () => undefined
      })
    ).toEqual({
      kind: 'pick',
      pick: expect.objectContaining({ targets: 'both', multiple: true })
    })
  })

  it('starts from a pick, and refuses to start without one', () => {
    expect(() => localFilesPlugin.create({})).toThrow(/nothing was picked/)
    const tree = treeOfPicked([picked('a.txt')])
    expect(localFilesPlugin.create({ tree })).toBeInstanceOf(LocalFilesReader)
  })
})
