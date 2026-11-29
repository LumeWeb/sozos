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
    const permits = Math.max(1, Math.floor(limit()))
    if (running >= permits)
      await new Promise<void>((resolve) => waiting.push(resolve))
    running++
    try {
      return await work()
    } finally {
      running--
      // Hand the freed rail to whoever asked first, in the order the callers asked.
      waiting.shift()?.()
    }
  }
}
