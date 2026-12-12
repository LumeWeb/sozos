import { railLimitUnreadable } from '@sozos/contracts'

/**
 * A permit pool for destination commits.
 *
 * Sia gives each commit an independent packed-upload handle, and its own tool runs
 * several, so the limit is memory: each commit holds about two slabs at its peak. A
 * caller that starts more work than there are rails waits for a permit; nothing is
 * refused or dropped, and the order of waiting is the order of asking.
 */
export function createWriteRails(limit: () => number) {
  let running = 0
  const waiting: (() => void)[] = []
  return async function rail<T>(work: () => Promise<T>): Promise<T> {
    const raw = limit()
    // `running < NaN` is false for every caller, so an unusable limit would park
    // the first commit forever instead of failing the call that read it. The refusal
    // is the destination's, before any work began, so it carries that name and a
    // rejection classifier can report the file as not committed.
    if (!Number.isFinite(raw))
      throw railLimitUnreadable(
        `A rail limit must be a finite number, got ${String(raw)}`
      )
    const permits = Math.max(1, Math.floor(raw))
    // The permit is taken before the wait: a caller that arrives while a waiter is
    // still resuming finds the rail held rather than free, so it waits its turn.
    if (running < permits) running++
    else await new Promise<void>((resolve) => waiting.push(resolve))
    try {
      return await work()
    } finally {
      // The freed rail passes to the caller that asked first, still held: the counter
      // moves only when nobody is waiting for it.
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}
