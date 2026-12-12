import { SelectionKind } from '@sozos/contracts'
import { getLogger } from '@logtape/logtape'
export type SiaInventoryCursor = { id: string; after: Date }
export type SiaEventSummary = {
  id: string
  deleted: boolean
  updatedAt: Date
  // `| undefined` on both: a deleted event carries no object, and a native event
  // may have no free() to call. The SDK's own summary types say the same.
  object?: { metadata: Uint8Array; free?(): void } | undefined
  free?(): void | undefined
}
export type SiaExistingVersion = {
  objectId: string
  metadataId: string
  path: string
  hash?: `sha256:${string}`
  size: number
  updatedAt: number
}

const text = new TextDecoder('utf-8', { fatal: true })

// The Sia Storage app normalizes directory segments before placing a remote
// object's metadata in its library. Keep this normalization in its adapter.
function appDirectory(path: string): string {
  return path
    .normalize('NFC')
    .split('/')
    .map((segment) => {
      let clean = ''
      for (const ch of segment) {
        const code = ch.codePointAt(0)!
        if (ch === '\\' || code < 0x20 || code === 0x7f) continue
        clean += ch
      }
      const trimmed = clean.trim()
      return /^\.+$/.test(trimmed) ? '' : trimmed.slice(0, 255)
    })
    .filter(Boolean)
    .join('/')
}

export function siaDisplayedPath(path: string): string {
  const slash = path.lastIndexOf('/')
  if (!path.startsWith('/') || slash === path.length - 1)
    throw new Error('Invalid destination path for Sia Storage')
  const directory = appDirectory(path.slice(0, slash))
  return `/${directory ? `${directory}/` : ''}${path.slice(slash + 1)}`
}

function readVersion(
  objectId: string,
  bytes: Uint8Array
): SiaExistingVersion | null {
  const raw: unknown = JSON.parse(text.decode(bytes))
  if (!raw || typeof raw !== 'object')
    throw new Error('Unreadable Sia Storage inventory metadata')
  const value = raw as Record<string, unknown>
  if (value.kind === 'thumb') return null
  if (
    value.version !== 1 ||
    value.kind !== SelectionKind.File ||
    typeof value.id !== 'string' ||
    !value.id ||
    typeof value.name !== 'string' ||
    !value.name ||
    value.name.includes('/') ||
    (value.directory !== undefined && typeof value.directory !== 'string') ||
    typeof value.size !== 'number' ||
    !Number.isSafeInteger(value.size) ||
    value.size < 0 ||
    typeof value.updatedAt !== 'number' ||
    !Number.isFinite(value.updatedAt) ||
    typeof value.hash !== 'string' ||
    (value.trashedAt !== null &&
      value.trashedAt !== undefined &&
      (typeof value.trashedAt !== 'number' ||
        !Number.isFinite(value.trashedAt)))
  )
    throw new Error('Unreadable Sia Storage inventory metadata')
  if (value.trashedAt != null) return null
  const directory = appDirectory(value.directory ?? '')
  // Released CLI/desktop files can carry a bare digest; other hashes are
  // unavailable, so they say nothing about content.
  const digest = value.hash.toLowerCase().replace(/^sha256:/, '')
  const hash = /^[a-f0-9]{64}$/.test(digest)
    ? (`sha256:${digest}` as const)
    : undefined
  return {
    objectId,
    metadataId: value.id,
    path: `/${directory ? `${directory}/` : ''}${value.name}`,
    ...(hash ? { hash } : {}),
    size: value.size,
    updatedAt: value.updatedAt
  }
}

/** Account-scoped event cursor and observed inventory. It does not promise the
 * remote is empty, and it cannot authorize retrying an uncertain write. Only a
 * complete successful refresh replaces the prior observation.
 */
const log = getLogger(['sozos', 'sia', 'storage'])

/** Settled, whatever it settled as. */
function noop(): void {}

export function createSiaInventoryScanner(
  read: (
    cursor: SiaInventoryCursor | null,
    limit: number
  ) => Promise<SiaEventSummary[]>,
  pageSize = 200,
  maxPages = 200
) {
  if (
    !Number.isSafeInteger(pageSize) ||
    pageSize <= 0 ||
    !Number.isSafeInteger(maxPages) ||
    maxPages <= 0
  )
    throw new Error('Invalid Sia Storage inventory scan limit')
  let byObject = new Map<string, SiaExistingVersion>()
  let cursor: SiaInventoryCursor | null = null
  /**
   * The scan reading now, and the one queued behind it.
   *
   * Two bins can be in the air at once, and both ask what the destination holds
   * before they write. A caller that arrives before the queued scan reads shares
   * its answer: that scan starts after the one running, so nothing the caller asked
   * about is older than the ask. A caller arriving later gets a scan of its own,
   * queued in turn, so a burst of questions costs at most one scan per wave rather
   * than one per caller.
   */
  type Scan = {
    promise: Promise<ReadonlyMap<string, readonly SiaExistingVersion[]>>
    /** True once it is reading, which closes the window to join it. */
    started: boolean
  }
  let running: Scan | undefined
  let pending: Scan | undefined
  /**
   * The last completed answer, and whether anything has changed since.
   *
   * The only writer of this inventory is this session, so between a completed scan
   * and the next commit nothing can have moved. A run verifies one file at a time
   * before sending it, and answering each of those from the last scan is the
   * difference between one listing and one per file. A commit clears this, so the
   * next verification still reads what we just wrote, and a scan that did not
   * complete leaves it cleared: uncertainty is never answered from a cache.
   */
  let answering: ReadonlyMap<string, readonly SiaExistingVersion[]> = new Map()
  let clean = false
  /**
   * Bumped by every write that lands.
   *
   * A scan can already be reading when a commit arrives, and the map it built
   * predates that commit. A scan that completes after this counter moved cannot
   * answer a later question, so it leaves the answer cleared and the next
   * verification reads again.
   */
  let generation = 0
  return {
    /** A write landed, so the next question must be asked again. */
    invalidate() {
      generation += 1
      clean = false
    },
    refresh(
      verify?: () => Promise<void>
    ): Promise<ReadonlyMap<string, readonly SiaExistingVersion[]>> {
      if (clean) {
        log.debug('the inventory answered from the last scan')
        return Promise.resolve()
          .then(() => verify?.())
          .then(() => answering)
      }
      const joinable = pending
      if (joinable && !joinable.started) {
        // Routine re-entrancy, and the same answer to the same question.
        log.debug('an inventory refresh was asked for while one was running')
        return joinable.promise
      }
      const after = running
      const startedAt = Date.now()
      let pageCount = 0
      let eventCount = 0
      const scan = { started: false } as Scan
      // Started on a microtask, so the scan is published before the body can fail: a
      // port that throws synchronously would otherwise clear a marker that had not
      // been set yet, and that rejection would answer every later call.
      scan.promise = Promise.resolve().then(
        async (): Promise<
          ReadonlyMap<string, readonly SiaExistingVersion[]>
        > => {
          const startedIn = generation
          try {
            if (after) await after.promise.then(noop, noop)
            scan.started = true
            running = scan
            if (after)
              log.debug(
                'an inventory refresh was asked for while one was running'
              )
            const staged = new Map(byObject)
            let nextCursor = cursor
            let complete = false
            for (let page = 0; page < maxPages; page++) {
              // One page at a time: the next read carries the cursor this one returned.
              // oxlint-disable-next-line no-await-in-loop
              const pageEvents = await read(nextCursor, pageSize)
              pageCount++
              eventCount += pageEvents.length
              let lastCursor: SiaInventoryCursor | null = null
              try {
                if (pageEvents.length > pageSize)
                  throw new Error('Invalid Sia Storage inventory page')
                for (const event of pageEvents) {
                  let object: SiaEventSummary['object']
                  try {
                    object = event.object
                    const id = event.id
                    const updatedAt = event.updatedAt
                    if (!id || !Number.isFinite(updatedAt.getTime()))
                      throw new Error('Invalid Sia Storage inventory event')
                    if (event.deleted) staged.delete(id)
                    else if (!object)
                      throw new Error('Incomplete Sia Storage inventory event')
                    else {
                      const version = readVersion(id, object.metadata)
                      if (version) staged.set(id, version)
                      else staged.delete(id)
                    }
                    lastCursor = { id, after: updatedAt }
                  } finally {
                    object?.free?.()
                  }
                }
              } finally {
                // Later events on a failed page also hold native handles.
                for (const event of pageEvents) event.free?.()
              }
              if (pageEvents.length < pageSize) {
                if (lastCursor) nextCursor = lastCursor
                complete = true
                break
              }
              if (
                !lastCursor ||
                (nextCursor &&
                  lastCursor.id === nextCursor.id &&
                  lastCursor.after.getTime() === nextCursor.after.getTime())
              ) {
                log.warning(
                  'the destination inventory stopped advancing at {cursor} on page {pages}',
                  {
                    cursor: lastCursor?.id ?? nextCursor?.id ?? 'unknown',
                    pages: pageCount,
                    events: eventCount
                  }
                )
                throw new Error('Sia Storage inventory cursor did not advance')
              }
              nextCursor = lastCursor
            }
            if (!complete) {
              log.warning(
                'the destination inventory reached its {limit}-page limit after {pages} pages',
                { limit: maxPages, pages: pageCount, events: eventCount }
              )
              throw new Error(
                'Sia Storage inventory incomplete: scan limit reached'
              )
            }
            await verify?.()
            byObject = staged
            cursor = nextCursor
            const files = new Map<string, Map<string, SiaExistingVersion>>()
            for (const version of byObject.values()) {
              const versions =
                files.get(version.path) ?? new Map<string, SiaExistingVersion>()
              versions.set(version.metadataId, version)
              files.set(version.path, versions)
            }
            // Counted from the map this refresh already built: a second walk over the
            // inventory to count its paths is work the default level never reads.
            log.info(
              'the destination inventory refreshed: {events} events in {pages} pages over {ms}ms',
              {
                pages: pageCount,
                events: eventCount,
                files: files.size,
                ms: Date.now() - startedAt
              }
            )
            const answer = new Map(
              [...files].map(([path, versions]) => [
                path,
                [...versions.values()]
              ])
            )
            if (generation === startedIn) {
              answering = answer
              clean = true
            }
            return answer
          } finally {
            if (running === scan) running = undefined
            if (pending === scan) pending = undefined
          }
        }
      )
      pending = scan
      return scan.promise
    }
  }
}

/** A fresh one-shot scan for non-session callers and tests. */
export async function scanSiaInventory(
  read: (
    cursor: SiaInventoryCursor | null,
    limit: number
  ) => Promise<SiaEventSummary[]>,
  pageSize = 200,
  maxPages = 200
): Promise<ReadonlyMap<string, readonly SiaExistingVersion[]>> {
  return createSiaInventoryScanner(read, pageSize, maxPages).refresh()
}
