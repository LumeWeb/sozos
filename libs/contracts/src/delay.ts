/**
 * One timer for the whole repo: retry backoff and a test that releases a queued
 * continuation both call it.
 */
export function delay(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
