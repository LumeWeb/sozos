/**
 * The two predicates the persistence layers ask of a stored record: `text` for a
 * string and `count` for a non-negative safe integer.
 *
 * Both layers use these functions, so the checkpoint parser and the split record
 * reader accept the same values.
 */
export function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/** A non-negative safe integer. Zero is a length. */
export function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
