export interface HeldJobLease {
  readonly lost: AbortSignal
  assertHeld(): void
}
export interface JobLease {
  withExclusive<T>(
    id: string,
    body: (held: HeldJobLease) => Promise<T>
  ): Promise<T>
}
/** Same-origin cooperative exclusion only; no weak fallback or takeover. */
export const browserJobLease: JobLease = {
  async withExclusive(id, body) {
    const locks = (
      globalThis as unknown as {
        navigator?: {
          locks?: {
            request<T>(
              name: string,
              options: { ifAvailable: boolean },
              body: (lock: unknown) => Promise<T>
            ): Promise<T>
          }
        }
      }
    ).navigator?.locks
    if (!locks)
      throw new Error(
        'This browser cannot safely run migrations because Web Locks are unavailable'
      )
    return locks.request(
      `sozos:migration:${id}`,
      { ifAvailable: true },
      async (lock) => {
        if (!lock)
          throw new Error('This migration is already running in another tab')
        let active = true
        const closed = new AbortController()
        try {
          return await body({
            lost: closed.signal,
            assertHeld() {
              if (!active) throw new Error('Migration lease is no longer held')
            }
          })
        } finally {
          active = false
          closed.abort()
        }
      }
    )
  }
}
