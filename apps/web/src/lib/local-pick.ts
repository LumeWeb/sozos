import {
  treeOfEntries,
  treeOfPicked,
  type LocalTree,
  type Reading
} from '@sozos/local-files'
import type { PickRequest } from '@sozos/cloud'
import type { EntryLike } from '@sozos/local-files'

/**
 * A pick of something on this machine, as a tree the driver reads.
 *
 * The browser offers two shapes and they are not the same: a file input answers
 * with files whose relative paths are already the reviewed paths, and a drop
 * answers with entries that must be walked. Both arrive here so the rest of the
 * app sees one thing.
 */

/** How a screen follows a walk and how it stops one. */
export type { Reading }

/** The parts of a drop this module reads. */
export interface DroppedData {
  readonly items?: readonly { webkitGetAsEntry?: () => unknown }[]
  readonly files?: readonly File[]
}

function fileList(data: DroppedData): File[] {
  return [...(data.files ?? [])]
}

/**
 * The entries a drop holds, or nothing when this browser exposes no entry.
 *
 * A browser that cannot describe a dropped folder as an entry still lists the files
 * that were dropped, which is the plain-file case; a dropped folder is then read as
 * the files inside it only when the entry API answered.
 */
export function droppedEntries(data: DroppedData): EntryLike[] {
  const entries: EntryLike[] = []
  for (const item of data.items ?? []) {
    // The browser's entry is the shape the walk reads: a name, a full path, and
    // either a reader or a file. The cast states that, because the DOM type for a
    // dropped entry is narrower than the walk's own.
    const entry = item.webkitGetAsEntry?.()
    if (entry) entries.push(entry as EntryLike)
  }
  return entries
}

/**
 * The tree a drop describes: entries when the browser has them, files otherwise.
 *
 * A drop is the only pick that can describe a folder large enough to take a while,
 * so the reading it reports and the signal that stops it are passed through; a file
 * input hands its whole list over at once and has nothing to report.
 */
export async function treeOfDrop(
  data: DroppedData,
  reading: Reading = {}
): Promise<LocalTree> {
  const entries = droppedEntries(data)
  if (entries.length > 0) return treeOfEntries(entries, reading)
  return treeOfPicked(fileList(data))
}

/** The tree a file input answers with. */
export function treeOfInput(files: readonly File[]): LocalTree {
  return treeOfPicked(files)
}

/**
 * Opens one native picker and resolves what it produced.
 *
 * A dismissed picker and a folder that holds nothing are different answers: a
 * dismissal fires `cancel` and resolves null, while a pick of an empty folder fires
 * `change` with no files. Only the second is something the person did.
 */
export function openPicker(
  request: PickRequest,
  folders: boolean
): Promise<File[] | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    if (folders) input.webkitdirectory = true
    else if (request.accept) input.accept = request.accept
    input.multiple = request.multiple
    input.addEventListener('change', () => resolve([...(input.files ?? [])]), {
      once: true
    })
    // A browser that reports a dismissal says so; one that does not leaves the
    // promise unresolved, which is why nothing else depends on an answer arriving.
    input.addEventListener('cancel', () => resolve(null), { once: true })
    input.click()
  })
}
