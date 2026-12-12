/**
 * The two predicates the persistence layers ask of a stored record: `text` for a
 * string and `count` for a non-negative safe integer.
 *
 * Both layers use these functions, so the checkpoint parser and the split record
 * reader accept the same values.
 */
import { PREVIEW_ROOT_PREFIX } from './keys'

export function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/** A non-negative safe integer. Zero is a length. */
export function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * An id a plan may carry.
 *
 * A record id has no separator in it, because `preview:<record>[:<item>[:<size>]]` is
 * read by its first segment: an id that contained one could be read as another record's
 * preview, and its evidence would be judged with a record it does not belong to. A
 * preview's own plan is named by that root, so a separator is allowed only under it.
 */
export function planId(value: unknown): value is string {
  if (!text(value)) return false
  if (!value.startsWith(PREVIEW_ROOT_PREFIX)) return !value.includes(':')
  // The first segment after the preview root names the record, so an empty one names
  // nothing and no record would ever judge the journal stored under it.
  const [, owner = ''] = value.split(':')
  return owner.length > 0
}
