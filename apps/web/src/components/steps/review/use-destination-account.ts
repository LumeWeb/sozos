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
  | { state: 'checking' }
  | { state: 'ready'; account: DestinationAccount }
  | { state: 'failed'; message: string }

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
    setSpace((previous) =>
      previous.state === 'checking' ? previous : { state: 'checking' }
    )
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
        if (active) setSpace({ state: 'failed', message: messageOf(cause) })
      }
    )
    return () => {
      active = false
    }
  }, [writer, version])
  return space
}
