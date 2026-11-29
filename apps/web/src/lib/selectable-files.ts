import type { CloudProvider } from '@sozos/cloud'
import {
  isFolder,
  reviewedChildPath,
  type FileResource,
  type FolderResource,
  type ResourceEntry
} from '@sozos/contracts'

/**
 * Whether a listed entry is a file this import can carry.
 *
 * The source decides which of its own formats are importable: a document it can
 * convert arrives as a file that says so, and only its length is still open. A
 * size of zero is evidence of an empty entry only when nothing is converting it.
 */
export function canSelectFile(file: FileResource): boolean {
  return Number.isSafeInteger(file.size) && (file.size > 0 || !!file.converted)
}

/**
 * Collect a complete source subtree before changing any selection.
 *
 * The walk refuses anything it cannot place: an entry whose id, parent or path
 * disagrees with where the walk found it stops the selection, because a folder
 * that lists something twice or misattributes a parent cannot be described
 * safely in a plan. A listing that reports itself incomplete stops it too: a partial
 * folder describes a different folder.
 *
 * Content equality is never inferred here. Two files with the same name and size
 * are two files until something reads them.
 */
export async function collectSelectableFiles(
  source: Pick<CloudProvider, 'listFolder'>,
  folder: FolderResource,
  options: {
    firstChildren?: ResourceEntry[]
    signal?: AbortSignal
    onProgress?: (count: number) => void
  } = {}
): Promise<FileResource[]> {
  const folders = [folder]
  const seenIds = new Set(['root', folder.id])
  const seenPaths = new Set(['/', folder.path])
  const files: FileResource[] = []
  let count = 0
  for (let index = 0; index < folders.length; index++) {
    const current = folders[index]!
    const directory = current.path === '/' ? '' : current.path.slice(1)
    const unsupported = { message: '' }
    const children =
      index === 0 && options.firstChildren
        ? options.firstChildren
        : source.listFolder(current.id, directory, (message) => {
            unsupported.message = message
          })
    /* oxlint-disable no-await-in-loop -- the listing is an async iterator: the walk reads one page at a time and refuses a cursor that does not advance */
    for await (const child of children) {
      if (options.signal?.aborted) throw new Error('Selection cancelled')
      if (unsupported.message)
        throw new Error(`Source listing incomplete: ${unsupported.message}`)
      const path = reviewedChildPath(directory, child.name)
      if (
        !child.id ||
        child.parentId !== current.id ||
        child.path !== path ||
        seenIds.has(child.id) ||
        seenPaths.has(path)
      )
        throw new Error(
          'This folder’s contents couldn’t be checked safely. Selection stopped.'
        )
      seenIds.add(child.id)
      seenPaths.add(path)
      if (++count > 5_000)
        throw new Error('More than 5,000 items found. Choose a smaller folder.')
      options.onProgress?.(count)
      if (isFolder(child)) folders.push(child)
      else if (canSelectFile(child)) files.push(child)
    }
    /* oxlint-enable no-await-in-loop */
    if (unsupported.message)
      throw new Error(`Source listing incomplete: ${unsupported.message}`)
  }
  if (options.signal?.aborted) throw new Error('Selection cancelled')
  return files
}
