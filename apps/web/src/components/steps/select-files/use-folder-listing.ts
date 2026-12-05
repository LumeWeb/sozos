import { useCallback, useEffect, useRef, useState } from 'react'
import { getLogger } from '@logtape/logtape'
import type { CloudProvider } from '@sozos/cloud'
import type { FolderResource, ResourceEntry } from '@sozos/contracts'

const log = getLogger(['sozos', 'app', 'ui'])

/**
 * What has been read from the source so far, and nothing about what is picked.
 *
 * A folder is listed once and remembered by id, so every later render (a box, a count, a search) reads the listing and does not
 * ask the drive twice. A read
 * that arrives after the listing moved on is dropped: a folder that answers late
 * must not put a renamed row back on screen.
 */
export const ROOT: FolderResource = {
  id: 'root',
  name: 'All files',
  path: '/',
  parentId: ''
}

export interface FolderListing {
  items: Map<string, ResourceEntry[]>
  expandedIds: Set<string>
  loadingIds: Set<string>
  /** The drive itself refused: there is nothing to show until it answers. */
  rootError: boolean
  /** Entries a drive listed and this app could not name, in the drive's words. */
  skipped: string[]
  expand(folder: FolderResource): Promise<void>
}

export function useFolderListing(
  sourceProvider: CloudProvider | null,
  enabled: boolean
): FolderListing {
  const [items, setItems] = useState<Map<string, ResourceEntry[]>>(new Map())
  // The listing is a cache, so it is read through a ref: an answer written here is
  // visible to the next press in the same tick, and a drive switch empties it before
  // anything asks what is already read.
  const cache = useRef<Map<string, ResourceEntry[]>>(new Map())
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const [loadingIds, setLoadingIds] = useState<Set<string>>(new Set())
  const [rootError, setRootError] = useState(false)
  // Kept per folder: a folder read again replaces what it said last time.
  const [skippedByFolder, setSkippedByFolder] = useState<Map<string, string[]>>(
    new Map()
  )
  const opened = useRef(false)
  const epoch = useRef(0)
  const inFlight = useRef(new Set<string>())
  const lastProvider = useRef<CloudProvider | null | undefined>(undefined)

  useEffect(() => {
    // Only a *different* drive invalidates what has been read. Re-running this
    // for the same provider would forget a listing that is still in flight and
    // start it again: one folder press, two requests to the drive.
    if (lastProvider.current === sourceProvider) return
    lastProvider.current = sourceProvider
    epoch.current++
    inFlight.current = new Set()
    opened.current = false
    cache.current = new Map()
    setItems(new Map())
    setSkippedByFolder(new Map())
    setExpandedIds(new Set())
    setLoadingIds(new Set())
    setRootError(false)
  }, [sourceProvider])

  const expand = useCallback(
    async (folder: FolderResource) => {
      if (folder.id !== ROOT.id) {
        if (expandedIds.has(folder.id)) {
          setExpandedIds((previous) => {
            const next = new Set(previous)
            next.delete(folder.id)
            return next
          })
          return
        }
        setExpandedIds((previous) => new Set(previous).add(folder.id))
      }
      if (
        !sourceProvider ||
        cache.current.has(folder.id) ||
        inFlight.current.has(folder.id)
      )
        return
      const pending = inFlight.current
      const turn = epoch.current
      pending.add(folder.id)
      if (folder.id === ROOT.id) setRootError(false)
      setLoadingIds((previous) => new Set(previous).add(folder.id))
      try {
        const children: ResourceEntry[] = []
        // One entry the app cannot name is one entry missing from the tree, not a
        // folder that will not open: the rest of the drive is still worth showing,
        // and the person is told which entry was left out.
        const skipped: string[] = []
        // A folder that lists something twice, or a child that disagrees with where
        // it was found, cannot be described safely in a plan.
        const seenIds = new Set([folder.id])
        const seenPaths = new Set<string>()
        for await (const item of sourceProvider.listFolder(
          folder.id,
          folder.path === '/' ? '' : folder.path.slice(1),
          (message) => skipped.push(message)
        )) {
          if (!item.id || seenIds.has(item.id) || seenPaths.has(item.path))
            throw new Error('Unsupported cyclic or ambiguous source hierarchy')
          seenIds.add(item.id)
          seenPaths.add(item.path)
          children.push(item)
        }
        if (turn === epoch.current) {
          cache.current.set(folder.id, children)
          setItems(new Map(cache.current))
          setSkippedByFolder((previous) =>
            new Map(previous).set(folder.id, skipped)
          )
        }
      } catch (cause) {
        // The screen says the drive has nothing to show; the message the drive gave
        // is the only thing that tells that apart from a folder it failed to list.
        log.warning('the folder {path} could not be listed: {message}', {
          path: folder.path,
          message: cause instanceof Error ? cause.message : String(cause)
        })
        if (turn === epoch.current) {
          if (folder.id === ROOT.id) setRootError(true)
          // A folder that would not list is closed again: an open folder with
          // nothing under it would read as an empty folder.
          else
            setExpandedIds((previous) => {
              const next = new Set(previous)
              next.delete(folder.id)
              return next
            })
        }
      } finally {
        pending.delete(folder.id)
        if (turn === epoch.current)
          setLoadingIds((previous) => {
            const next = new Set(previous)
            next.delete(folder.id)
            return next
          })
      }
    },
    [expandedIds, sourceProvider]
  )

  useEffect(() => {
    if (!sourceProvider || opened.current || !enabled) return
    opened.current = true
    void expand(ROOT)
  }, [enabled, expand, sourceProvider])

  return {
    items,
    expandedIds,
    loadingIds,
    rootError,
    skipped: [...skippedByFolder.values()].flat(),
    expand
  }
}
