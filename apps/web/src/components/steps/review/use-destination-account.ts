import { useEffect, useState } from 'react'
import type { DestinationAccount } from '@sozos/contracts'
import type { SiaStorageWriter } from '@sozos/sia-storage'
import { messageOf } from '@sozos/contracts'

/**
 * What the account the session is bound to can hold.
 *
 * Read when the session opens, not on a timer: the review decides whether an import
 * fits from the answer it is given now, and a figure that refreshes while nobody is
 * looking is a destination being read behind the person's back.
 */
export type DestinationSpace =
  | { state: 'idle' }
  | { state: 'checking'; account?: DestinationAccount }
  | { state: 'ready'; account: DestinationAccount }
  | { state: 'failed'; message: string; account?: DestinationAccount }

/**
 * The last figures the account answered, if it ever did.
 *
 * A read in flight, or one that failed, does not retract an answer already given:
 * the review keeps measuring against it, and the run keeps its gate. Admitting an
 * import because the second read was slow is worse than refusing one that a freed
 * block would have allowed.
 */
export function accountOf(space: DestinationSpace): DestinationAccount | null {
  return 'account' in space ? (space.account ?? null) : null
}

function sameAccount(a: DestinationAccount, b: DestinationAccount): boolean {
  return (
    a.limitBytes === b.limitBytes &&
    a.pinnedBytes === b.pinnedBytes &&
    a.freeBytes === b.freeBytes &&
    a.lastUsedAt === b.lastUsedAt
  )
}

export function useDestinationAccount(
  writer: SiaStorageWriter | null,
  /** Bumped by a person asking for another reading. */
  version = 0
): DestinationSpace {
  const [space, setSpace] = useState<DestinationSpace>({ state: 'idle' })
  useEffect(() => {
    if (!writer?.account) {
      // Idle is the answer whether or not it is already the state: a fresh object
      // here would be a state change on every render.
      setSpace((previous) =>
        previous.state === 'idle' ? previous : { state: 'idle' }
      )
      return
    }
    let active = true
    setSpace((previous) => {
      const held = accountOf(previous)
      if (previous.state === 'checking' && (previous.account ?? null) === held)
        return previous
      // The figures already given stay readable while the next ones are read.
      return { state: 'checking', ...(held ? { account: held } : {}) }
    })
    void writer.account().then(
      (account) => {
        if (!active) return
        // The same figures are the same answer.
        setSpace((previous) =>
          previous.state === 'ready' && sameAccount(previous.account, account)
            ? previous
            : { state: 'ready', account }
        )
      },
      (cause) => {
        if (!active) return
        const message = messageOf(cause)
        setSpace((previous) => {
          const held = accountOf(previous)
          if (
            previous.state === 'failed' &&
            previous.message === message &&
            (previous.account ?? null) === held
          )
            return previous
          // A failed reading does not withdraw the last one.
          return {
            state: 'failed',
            message,
            ...(held ? { account: held } : {})
          }
        })
      }
    )
    return () => {
      active = false
    }
  }, [writer, version])
  return space
}
