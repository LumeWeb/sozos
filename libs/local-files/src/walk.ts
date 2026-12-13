/**
 * Turns what the browser hands over for a pick or a drop into reviewed paths.
 *
 * Two shapes arrive. A file input gives a `FileList` whose files carry
 * `webkitRelativePath`, which is already the path under the folder the person
 * chose. A drop gives `FileSystemEntry` objects, which are walked: a directory
 * reader answers at most a hundred entries per call, so a loop is mandatory rather
 * than defensive.
 */

/** The parts of a dropped entry this package reads. */
export interface EntryLike {
  readonly name: string
  readonly fullPath: string
  readonly isDirectory: boolean
  readonly isFile: boolean
  file(ok: (file: File) => void, fail?: (error: unknown) => void): void
  createReader(): {
    readEntries(
      ok: (entries: EntryLike[]) => void,
      fail?: (error: unknown) => void
    ): void
  }
}

/** A picked file. The browser reports where it sat inside the chosen folder. */
export type PickedFile = File

/** Deepest a walk descends before it stops reading a tree. */
export const MAX_DEPTH = 64
/** Most files one pick admits, so a huge folder ends in a report, not a hang. */
export const MAX_FILES = 100_000

/** One thing a walk gave up on, named so a screen can say what it left out. */
export interface Skipped {
  readonly path: string
  readonly reason: string
}

/**
 * How a screen follows a walk and how it stops one.
 *
 * A pick of a large folder takes long enough that the person needs to see it moving,
 * and long enough that they may change their mind. Stopping keeps what arrived and
 * names the folder it cut short.
 */
export interface Reading {
  readonly onProgress?: (files: number) => void
  readonly signal?: AbortSignal
}

export interface Walked {
  readonly files: readonly { readonly path: string; readonly file: File }[]
  readonly folders: readonly string[]
  readonly skipped: readonly Skipped[]
}

/** `/a/b`: the path a picked file is reviewed under. */
function reviewedPath(relative: string): string {
  return (
    '/' +
    relative
      .split('/')
      .filter((part) => part !== '')
      .join('/')
  )
}

/**
 * The path of a picked file: its relative path inside the chosen folder, or its
 * own name when a single file was picked.
 */
export function pickedPath(file: PickedFile): string {
  const relative = file.webkitRelativePath.trim()
  return reviewedPath(relative ? relative : file.name)
}

/** Reads one directory completely, one page of at most a hundred entries at a time. */
async function readDirectory(
  entry: EntryLike,
  onBatch: (entries: readonly EntryLike[]) => Promise<boolean | void>
): Promise<void> {
  const reader = entry.createReader()
  for (;;) {
    const batch = await new Promise<EntryLike[]>((resolve, reject) => {
      reader.readEntries(resolve, reject)
    })
    // An empty page is the end of the directory; a page shorter than the cap still
    // needs the next call, because the reader pages by count and not by end.
    if (batch.length === 0) return
    // A batch that answers false has ended the reading: asking for the next page
    // would keep the walk unsettled after the press that stopped it.
    if ((await onBatch(batch)) === false) return
  }
}

/**
 * Walks what was dropped or picked, collecting reviewed paths.
 *
 * A directory that comes back around to a path the walk already visited is a
 * cycle the browser cannot see: following it would never end, so the walk stops at
 * that entry and reports it. The browser has already resolved a symbolic link by
 * the time an entry exists, so a link is read as what it points at.
 */
export async function walk(
  roots: readonly EntryLike[],
  onFile: (path: string, file: File) => void,
  reading: Reading = {}
): Promise<Walked> {
  const files: { path: string; file: File }[] = []
  const folders = new Set<string>()
  const skipped: Skipped[] = []
  const visited = new Set<string>()
  let capped = false

  const stopped = () => reading.signal?.aborted === true
  /** The folders already named as left short, so one stop names each once. */
  const cut = new Set<string>()
  const nameCut = (path: string) => {
    if (cut.has(path)) return
    cut.add(path)
    skipped.push({
      path,
      reason: 'reading was stopped before this folder was finished'
    })
  }

  const take = async (entry: EntryLike, depth: number): Promise<void> => {
    const path = reviewedPath(entry.fullPath)
    if (stopped()) {
      // A root the stop arrived before is a folder nobody read, and saying so is
      // what keeps a tree from claiming a folder it never opened.
      if (depth === 1)
        skipped.push({
          path,
          reason: 'reading was stopped before this folder was read'
        })
      return
    }
    if (entry.isDirectory) {
      if (visited.has(path)) {
        skipped.push({
          path,
          reason: 'this folder leads back to one already read'
        })
        return
      }
      if (depth > MAX_DEPTH) {
        skipped.push({ path, reason: 'this folder sits too deep to read' })
        return
      }
      visited.add(path)
      folders.add(path)
      await readDirectory(entry, async (batch) => {
        if (stopped()) {
          // A folder half read is not the folder the person picked, so it is named
          // as left rather than reported as whole, and the reader is left alone.
          nameCut(path)
          return false
        }
        for (const child of batch) {
          if (files.length >= MAX_FILES) {
            // A pick larger than the cap reads what it can and says so: a tree
            // reported as whole would review a folder that is only half of one.
            if (!capped)
              skipped.push({
                path,
                reason: 'it holds too many files to read them all'
              })
            capped = true
            return
          }
          await take(child, depth + 1)
        }
      })
      // The last page has no page after it to notice a stop, so the folder is named
      // here: a folder cut short is never reported as whole.
      if (stopped()) nameCut(path)
      return
    }
    if (!entry.isFile) return
    if (files.length >= MAX_FILES) {
      if (!capped)
        skipped.push({
          path: reviewedPath(entry.fullPath),
          reason: 'it holds too many files to read them all'
        })
      capped = true
      return
    }
    const file = await new Promise<File>((resolve, reject) => {
      entry.file(resolve, reject)
    })
    files.push({ path, file })
    onFile(path, file)
    reading.onProgress?.(files.length)
  }

  for (const root of roots) await take(root, 1)
  return { files, folders: [...folders], skipped }
}

/**
 * The folders a picked file list implies.
 *
 * A folder input reports files only, so a folder with nothing in it is invisible
 * and cannot be reviewed. Every folder an entry sits in is added so a listing can
 * be answered, and a tree with no files at all yields nothing.
 */
export function foldersOf(
  files: readonly { readonly path: string }[]
): string[] {
  const folders = new Set<string>()
  for (const { path } of files) {
    let current = path
    for (;;) {
      const cut = current.lastIndexOf('/')
      current = cut <= 0 ? '/' : current.slice(0, cut)
      if (folders.has(current)) break
      folders.add(current)
      if (current === '/') break
    }
  }
  return [...folders]
}
