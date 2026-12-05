import { describe, expect, it } from 'vitest'
import type { CloudProvider } from '@sozos/cloud'
import type {
  ByteSize,
  FileResource,
  FolderResource,
  ResourceEntry
} from '@sozos/contracts'
import { canSelectFile, collectSelectableFiles } from '@/lib/selectable-files'

const root: FolderResource = {
  id: 'root',
  name: 'My Drive',
  path: '/',
  parentId: ''
}

function storedFile(overrides: Partial<FileResource> = {}): FileResource {
  return {
    id: 'file-1',
    name: 'photo.jpg',
    path: '/photo.jpg',
    size: 2048 as ByteSize,
    modifiedTime: 1,
    mimeType: 'image/jpeg',
    parentId: 'root',
    ...overrides
  }
}

/** A document the source will convert: its length is a bound until measured. */
function convertedFile(overrides: Partial<FileResource> = {}): FileResource {
  return {
    id: 'doc-1',
    name: 'Budget.docx',
    path: '/Budget.docx',
    size: 0 as ByteSize,
    modifiedTime: 1,
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    parentId: 'root',
    revision: 'v3',
    converted: { from: 'google-doc', label: 'Google Doc' },
    ...overrides
  }
}

function providerListing(
  children: ResourceEntry[],
  options: { unsupported?: string } = {}
): Pick<CloudProvider, 'listFolder'> {
  return {
    listFolder(folderId, _directory, onUnsupported) {
      return (async function* () {
        for (const child of children) {
          if (child.parentId !== folderId)
            throw new Error(`${child.name} is not in ${folderId}`)
          yield child
        }
        if (options.unsupported) onUnsupported?.(options.unsupported)
      })()
    }
  }
}

describe('canSelectFile', () => {
  it('keeps a converted document whose length is not known yet', () => {
    expect(canSelectFile(convertedFile())).toBe(true)
  })

  it('still refuses an empty entry that nothing is converting', () => {
    expect(canSelectFile(storedFile({ size: 0 as ByteSize }))).toBe(false)
  })

  it('accepts a stored file with bytes', () => {
    expect(canSelectFile(storedFile())).toBe(true)
  })
})

describe('collectSelectableFiles', () => {
  it('collects a converted document and leaves out the empty file beside it', async () => {
    const { files } = await collectSelectableFiles(
      providerListing([
        convertedFile(),
        storedFile({
          id: 'empty',
          name: 'empty.txt',
          path: '/empty.txt',
          size: 0 as ByteSize
        })
      ]),
      root
    )

    expect(files.map((file) => file.path)).toEqual(['/Budget.docx'])
  })

  it('carries the rest of a folder and says what the drive left out', async () => {
    // One name a destination path cannot hold is not a reason to cost the person
    // every other file in the folder.
    const { files, skipped } = await collectSelectableFiles(
      providerListing([storedFile()], {
        unsupported: '"Survey" was skipped: Google Forms cannot be imported.'
      }),
      root
    )
    expect(files.map((file) => file.path)).toEqual(['/photo.jpg'])
    expect(skipped).toEqual([
      '"Survey" was skipped: Google Forms cannot be imported.'
    ])
  })
})
