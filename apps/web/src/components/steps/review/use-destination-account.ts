import { useEffect, useMemo, useState } from 'react'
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
 * The states one reading of an account can be in.
 *
 * Its own set: an item's lifecycle state spells four of these five words differently
 * and means something else by them, so a reading never borrows one of them.
 */
const SPACE_STATE = {
  Idle: 'idle',
  Checking: 'checking',
  Ready: 'ready',
  Failed: 'failed'
} as const

/** There is no account to read, which is the state before there is a session. */
const IDLE: DestinationSpace = { state: SPACE_STATE.Idle }

/** Asked, and not answered yet. */
const CHECKING: DestinationSpace = { state: SPACE_STATE.Checking }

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

/** An answer, and the read it answers: a figure belongs to one session and one ask. */
type Reading = {
  writer: SiaStorageWriter
  version: number
  space: Exclude<DestinationSpace, { state: 'checking' | 'idle' }>
}

export function useDestinationAccount(
  writer: SiaStorageWriter | null,
  /** Bumped by a person asking for another reading. */
  version = 0
): DestinationSpace {
  const [reading, setReading] = useState<Reading | null>(null)
  const held = reading ? accountOf(reading.space) : null
  // A read that has not answered yet is still one answer: the figures it stands in
  // for are what make it a different one, so a render for another reason returns
  // the same value rather than a copy of it.
  const checking = useMemo<DestinationSpace>(
    () => (held ? { state: SPACE_STATE.Checking, account: held } : CHECKING),
    [held]
  )

  useEffect(() => {
    if (!writer?.account) return
    let active = true
    void writer.account().then(
      (account) => {
        if (!active) return
        setReading((previous) => {
          const answered = previous?.space
          // The same figures are the same answer.
          return {
            writer,
            version,
            space:
              answered?.state === 'ready' &&
              sameAccount(answered.account, account)
                ? answered
                : { state: SPACE_STATE.Ready, account }
          }
        })
      },
      (cause) => {
        if (!active) return
        const message = messageOf(cause)
        setReading((previous) => {
          // Figures belong to the session that answered: another session's are not
          // this one's fallback, while the same session asking again keeps them.
          const mine = previous?.writer === writer ? previous : null
          const answered = mine?.space
          const last = mine ? accountOf(mine.space) : null
          if (
            answered?.state === SPACE_STATE.Failed &&
            answered.message === message &&
            (answered.account ?? null) === last
          )
            return { writer, version, space: answered }
          // A failed reading does not withdraw the last one.
          return {
            writer,
            version,
            space: {
              state: SPACE_STATE.Failed,
              message,
              ...(last ? { account: last } : {})
            }
          }
        })
      }
    )
    return () => {
      active = false
    }
  }, [writer, version])

  // A session that is gone has no account to read, and a reading taken for another
  // session or another ask is not this render's answer.
  if (!writer?.account) return IDLE
  if (reading?.writer === writer && reading.version === version)
    return reading.space
  return checking
}
