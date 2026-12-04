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

export function useDestinationAccount(
  writer: SiaStorageWriter | null
): DestinationSpace {
  const [space, setSpace] = useState<DestinationSpace>({ state: 'idle' })
  useEffect(() => {
    if (!writer?.account) {
      setSpace({ state: 'idle' })
      return
    }
    let active = true
    setSpace({ state: 'checking' })
    void writer.account().then(
      (account) => {
        if (active) setSpace({ state: 'ready', account })
      },
      (cause) => {
        if (active) setSpace({ state: 'failed', message: messageOf(cause) })
      }
    )
    return () => {
      active = false
    }
  }, [writer])
  return space
}
