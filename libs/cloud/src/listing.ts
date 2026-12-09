import type { Logger } from '@logtape/logtape'
import { isFolder, type ResourceEntry, SelectionKind } from '@sozos/contracts'

/**
 * One entry of a listing answer, printed as the drive sent it.
 *
 * A page of a drive's answer reaches the screen through the drive's own JSON
 * shape, a framework's normalization and this build's mapping. A name, a length or
 * a type that arrives wrong has to name the field it came from, so the answer is
 * printed beside the reading, and a value keeps the form it arrived in: `"1024"`
 * and `1024` are the same number and are not the same answer.
 */
export function asSent(source: Record<string, unknown>): string {
  return pairs(source)
}

/** What the mapping settled for that entry, in the fields a listing decides. */
export function asRead(entry: ResourceEntry): string {
  if (isFolder(entry))
    return pairs({
      kind: 'folder',
      id: entry.id,
      name: entry.name,
      path: entry.path
    })
  return pairs({
    kind: SelectionKind.File,
    id: entry.id,
    name: entry.name,
    path: entry.path,
    size: entry.size,
    mimeType: entry.mimeType,
    modifiedTime: entry.modifiedTime
  })
}

/**
 * Records one entry: the answer the drive gave and what was read from it.
 *
 * Debug, because it is a line per file and a listing is a page of them; somebody
 * tracing a name that came out wrong asks for it with `?log=debug`.
 */
export function logListing(
  log: Logger,
  source: Record<string, unknown>,
  entry: ResourceEntry
): void {
  // Nothing is built when nobody is tracing: the default level is a warning, and a
  // listing is a page of entries, so reading every field to throw the string away
  // would be work done per file on every import.
  if (!log.isEnabledFor('debug')) return
  log.debug('the drive answered {source} and it was read as {read}', {
    source: asSent(source),
    read: asRead(entry)
  })
}

/**
 * Records the end of a listing: what the drive was asked, how many entries it
 * answered, how many were sent on, and over how many pages.
 *
 * Info, because a folder the drive answered with nothing and a folder whose every
 * entry was dropped read the same on screen — both say the folder has no files —
 * and this is the line that names which of the two happened.
 */
export function logListingEnd(
  log: Logger,
  source: string,
  counts: { asked: string; pages: number; answered: number; sent: number }
): void {
  log.info(
    'the {source} listing was asked {asked} and ended: {answered} entries answered, {sent} sent on, {pages}',
    {
      source,
      asked: counts.asked,
      answered: counts.answered,
      sent: counts.sent,
      pages: counts.pages === 1 ? '1 page' : `${counts.pages} pages`
    }
  )
}

/** Longer values are cut: one answer is worth a line, not a screen of it. */
const VALUE_LIMIT = 200

function pairs(source: Record<string, unknown>): string {
  return Object.entries(source)
    .map(([key, value]) => `${key}=${asArrived(value)}`)
    .join(' ')
}

/** A value as it arrived: undefined and null named, everything else as JSON. */
function asArrived(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  const text = JSON.stringify(value) ?? 'undefined'
  return text.length > VALUE_LIMIT ? `${text.slice(0, VALUE_LIMIT)}…` : text
}
