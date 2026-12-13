import type { Storage } from 'unstorage'
import type { CloudProvider } from '@sozos/cloud'
import {
  isFolder,
  reviewedChildPath,
  sameBinding,
  validBinding,
  type FileResource,
  type FileWriter,
  type FolderResource
} from '@sozos/contracts'
import { confirmedCopyHistory, type ConfirmedCopy } from '@sozos/persist'

/**
 * How many entries one incremental check will re-read.
 *
 * The bound is about the check finishing: it decides whether a folder changed under
 * the person, so a walk long enough for the folder to change again cannot answer. It
 * is not a statement about how many files an import may hold.
 */
export const INCREMENTAL_SCAN_LIMIT = 5_000

/** What this browser can say about a listed file it reviewed before. */
export enum History {
  UnchangedSource = 'unchanged-source',
  ChangedSource = 'changed-source',
  Unverified = 'unverified'
}

export type IncrementalScan = {
  toImport: FileResource[]
  observed: { file: FileResource; history: History }[]
  scannedCount: number
}

/** Whether a listed file is the one this browser reviewed, when it can tell. */
function historyOf(
  prior: ConfirmedCopy | undefined,
  file: FileResource,
  sameSize: boolean
): History {
  if (!prior?.revision || !file.revision) return History.Unverified
  const unchanged =
    prior.revision === file.revision &&
    prior.path === file.path &&
    sameSize &&
    prior.modifiedTime === file.modifiedTime
  return unchanged ? History.UnchangedSource : History.ChangedSource
}

/** Discovery only: no credentials, writes, automatic replacement, or equality inference. */
export async function scanIncremental(
  source: Pick<CloudProvider, 'describe' | 'listFolder'>,
  destination: Pick<FileWriter, 'describe' | 'inspectExisting'>,
  storage: Storage,
  options: {
    folder?: FolderResource
    signal?: AbortSignal
    onProgress?: (count: number) => void
  } = {}
): Promise<IncrementalScan> {
  const { folder, signal, onProgress } = options
  const check = () => {
    if (signal?.aborted) throw new Error('Incremental scan cancelled')
  }
  if (!destination.inspectExisting)
    throw new Error('Destination cannot inspect existing paths')
  const [sourceBinding, destinationBinding] = await Promise.all([
    source.describe('root'),
    destination.describe()
  ])
  check()
  if (!validBinding(sourceBinding) || !validBinding(destinationBinding))
    throw new Error('Authenticated account identity is unavailable')
  const seenIds = new Set(['root'])
  const seenPaths = new Set(['/'])
  if (folder && folder.id !== 'root') {
    // The picker may hold a stale folder after a move. Re-walking its ancestry
    // is what decides where new writes land.
    const parts = folder.path.split('/').slice(1)
    if (!parts.length || parts.some((part) => !part))
      throw new Error('This folder changed. Browse to it again.')
    let parentId = 'root'
    let finalParentId = 'root'
    let directory = ''
    for (const part of parts) {
      check()
      const path = reviewedChildPath(directory, part)
      let matched: FolderResource | null = null
      const unsupported = { message: '' }
      /* oxlint-disable no-await-in-loop -- the listing is an async iterator: the ledger reads one page at a time */
      for await (const entry of source.listFolder(
        parentId,
        directory,
        (message) => {
          unsupported.message = message
        }
      )) {
        check()
        if (unsupported.message)
          throw new Error(`Incremental scan incomplete: ${unsupported.message}`)
        if (entry.name !== part) continue
        if (
          !isFolder(entry) ||
          entry.parentId !== parentId ||
          entry.path !== path ||
          matched
        )
          throw new Error('This folder changed. Browse to it again.')
        matched = entry
      }
      /* oxlint-enable no-await-in-loop */
      if (unsupported.message)
        throw new Error(`Incremental scan incomplete: ${unsupported.message}`)
      if (!matched || seenIds.has(matched.id) || seenPaths.has(matched.path))
        throw new Error('This folder changed. Browse to it again.')
      seenIds.add(matched.id)
      seenPaths.add(matched.path)
      finalParentId = parentId
      parentId = matched.id
      directory = path.slice(1)
    }
    if (
      parentId !== folder.id ||
      finalParentId !== folder.parentId ||
      folder.name !== parts.at(-1)
    )
      throw new Error('This folder changed. Browse to it again.')
  } else if (folder && (folder.id !== 'root' || folder.path !== '/')) {
    throw new Error('This folder changed. Browse to it again.')
  }
  const folders = [{ id: folder?.id ?? 'root', path: folder?.path ?? '/' }]
  const files: FileResource[] = []
  let scanned = 0
  for (let index = 0; index < folders.length; index++) {
    check()
    // Named apart from the requested `folder` on purpose: this is the walk
    // frontier, which grows as children are found, not the folder asked about.
    const scope = folders[index]!
    const directory = scope.path === '/' ? '' : scope.path.slice(1)
    const unsupported = { message: '' }
    /* oxlint-disable no-await-in-loop -- the listing is an async iterator: the ledger reads one page at a time */
    for await (const entry of source.listFolder(
      scope.id,
      directory,
      (message) => {
        unsupported.message = message
      }
    )) {
      check()
      if (unsupported.message)
        throw new Error(`Incremental scan incomplete: ${unsupported.message}`)
      const path = reviewedChildPath(directory, entry.name)
      if (
        entry.parentId !== scope.id ||
        entry.path !== path ||
        seenIds.has(entry.id) ||
        seenPaths.has(path)
      )
        throw new Error(
          'This folder’s contents couldn’t be checked safely. The check has stopped.'
        )
      seenIds.add(entry.id)
      seenPaths.add(path)
      if (++scanned > INCREMENTAL_SCAN_LIMIT)
        throw new Error(
          `More than ${INCREMENTAL_SCAN_LIMIT} items to re-check. A folder this large cannot be checked before it changes again.`
        )
      if (!isFolder(entry)) {
        if (
          !Number.isSafeInteger(entry.size) ||
          (entry.size <= 0 && !entry.converted)
        )
          throw new Error(
            'An unsupported source file prevents a complete incremental scan'
          )
        files.push(entry)
      } else folders.push({ id: entry.id, path })
      onProgress?.(scanned)
    }
    /* oxlint-enable no-await-in-loop */
    if (unsupported.message)
      throw new Error(`Incremental scan incomplete: ${unsupported.message}`)
  }
  check()
  const observed = new Set<string>()
  if (files.length) {
    // One account-bound event-feed refresh supplies the destination metadata
    // for this entire scope; fetching file contents is not necessary.
    const paths = files.map((file) => file.path)
    const found = await destination.inspectExisting(paths)
    check()
    if (
      !Array.isArray(found) ||
      found.some(
        (item) =>
          !paths.includes(item.path) ||
          !item.id ||
          !Number.isSafeInteger(item.size) ||
          item.size < 0
      )
    )
      throw new Error('Destination returned an invalid incremental inventory')
    for (const item of found) observed.add(item.path)
  }
  // A confirmed copy records a prior confirmed write; the destination's current
  // visible version may differ. The
  // ledger holds only what this comparison reads, so a finished import no longer
  // has to keep its whole journal to answer one question.
  const history = await confirmedCopyHistory(
    storage,
    sourceBinding,
    destinationBinding
  )
  check()
  const [sourceAfter, destinationAfter] = await Promise.all([
    source.describe('root'),
    destination.describe()
  ])
  check()
  if (
    !validBinding(sourceAfter) ||
    !validBinding(destinationAfter) ||
    !sameBinding(sourceAfter, sourceBinding) ||
    !sameBinding(destinationAfter, destinationBinding)
  )
    throw new Error(
      'Your account changed during the file check. Reconnect and start a new check.'
    )
  return {
    scannedCount: scanned,
    toImport: files.filter((file) => !observed.has(file.path)),
    observed: files
      .filter((file) => observed.has(file.path))
      .map((file) => {
        const prior = history.get(file.id)
        // A converted file has no stored length: listing shows a bound and the plan
        // holds the measured length, so only the document's revision can say
        // whether the source moved.
        const sameSize = file.converted ? true : prior?.size === file.size
        const historyState = historyOf(prior, file, sameSize)
        return { file, history: historyState }
      })
  }
}
