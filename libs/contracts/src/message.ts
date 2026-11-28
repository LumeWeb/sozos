/**
 * Returns a sentence for whatever a rejected promise produced: an `Error`, a string
 * from a provider, or a structured value from a worker boundary.
 *
 * Pass `fallback` when the caller's sentence describes the failure better, as with a
 * drive that could not be configured. Without one, anything that is not an `Error` is
 * stringified.
 */
export function messageOf(
  cause: unknown,
  fallback: string = String(cause)
): string {
  return cause instanceof Error ? cause.message : fallback
}
