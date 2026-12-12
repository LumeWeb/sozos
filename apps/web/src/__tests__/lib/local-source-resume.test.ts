import { describe, expect, it } from 'vitest'
import { LocalFilesReader, treeOfPicked } from '@sozos/local-files'
import { sameReviewedFiles } from '@sozos/transfer'
import type { FileResource } from '@sozos/contracts'

/**
 * What a resumed import of a folder on this machine rests on.
 *
 * A reload stores nothing for this source, so the person points at the folder
 * again. The rows a saved import kept are matched by the path they were reviewed
 * under, and the revision is what decides whether the file behind that path is
 * still the file that was reviewed.
 */

function picked(relative: string, bytes: string, time = 1_700_000_000_000) {
  const name = relative.slice(relative.lastIndexOf('/') + 1)
  const file = new File([bytes], name, { lastModified: time })
  Object.defineProperty(file, 'webkitRelativePath', { value: relative })
  return file
}

async function metadataOf(
  reader: LocalFilesReader,
  paths: readonly string[]
): Promise<FileResource[]> {
  return Promise.all(paths.map((path) => reader.getMetadata(path)))
}

describe('resuming a folder on this computer', () => {
  it('reads a re-picked file back under the path the review recorded', async () => {
    const first = await metadataOf(
      new LocalFilesReader(treeOfPicked([picked('Photos/a.jpg', 'aaa')])),
      ['/Photos/a.jpg']
    )
    const again = await metadataOf(
      new LocalFilesReader(treeOfPicked([picked('Photos/a.jpg', 'aaa')])),
      ['/Photos/a.jpg']
    )
    // New objects, same file: the row is the one that was reviewed.
    expect(sameReviewedFiles(first, again)).toBe(true)
  })

  it('refuses a row whose file changed between the review and the resume', async () => {
    const first = await metadataOf(
      new LocalFilesReader(treeOfPicked([picked('Photos/a.jpg', 'aaa')])),
      ['/Photos/a.jpg']
    )
    const changed = await metadataOf(
      new LocalFilesReader(
        treeOfPicked([picked('Photos/a.jpg', 'aaaa', 1_700_000_100_000)])
      ),
      ['/Photos/a.jpg']
    )
    expect(sameReviewedFiles(first, changed)).toBe(false)
    await expect(
      new LocalFilesReader(
        treeOfPicked([picked('Photos/a.jpg', 'aaa')])
      ).readFile('/Photos/a.jpg', undefined, undefined, {
        revision: changed[0]!.revision
      })
    ).rejects.toThrow(/changed on this computer since the review/)
  })

  it('refuses a file whose bytes changed without its size changing', async () => {
    const first = await metadataOf(
      new LocalFilesReader(treeOfPicked([picked('Photos/a.jpg', 'aaa')])),
      ['/Photos/a.jpg']
    )
    // Same length, new modification time: the only thing that can report the edit.
    const edited = await metadataOf(
      new LocalFilesReader(
        treeOfPicked([picked('Photos/a.jpg', 'bbb', 1_700_000_100_000)])
      ),
      ['/Photos/a.jpg']
    )
    expect(edited[0]!.size).toBe(first[0]!.size)
    expect(sameReviewedFiles(first, edited)).toBe(false)
  })

  it('reads each path from its own folder, not from the name they share', async () => {
    const reader = new LocalFilesReader(
      treeOfPicked([
        picked('Photos/a.jpg', 'aaaa'),
        picked('Archive/a.jpg', 'aa', 1_700_000_500_000)
      ])
    )
    const [photos, archive] = await metadataOf(reader, [
      '/Photos/a.jpg',
      '/Archive/a.jpg'
    ])
    expect(photos!.path).toBe('/Photos/a.jpg')
    expect(archive!.path).toBe('/Archive/a.jpg')
    expect(photos!.size).toBe(4)
    expect(archive!.size).toBe(2)
    expect(photos!.revision).not.toBe(archive!.revision)
  })

  it('reports a path the re-picked folder no longer holds', async () => {
    const reader = new LocalFilesReader(
      treeOfPicked([picked('Photos/b.jpg', 'b')])
    )
    await expect(reader.getMetadata('/Photos/a.jpg')).rejects.toThrow(
      /No file was picked/
    )
  })
})
