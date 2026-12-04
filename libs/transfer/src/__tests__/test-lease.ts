/** Test-only local lease. No runtime path falls back to it. */
import type { JobLease } from '../lease'
export function createTestLease(): JobLease {
  const ids = new Set<string>()
  return {
    async withExclusive(id, body) {
      if (ids.has(id))
        throw new Error('This migration is already running in another tab')
      ids.add(id)
      try {
        return await body({
          lost: new AbortController().signal,
          assertHeld() {
            if (!ids.has(id)) throw new Error('Lease lost')
          }
        })
      } finally {
        ids.delete(id)
      }
    }
  }
}
