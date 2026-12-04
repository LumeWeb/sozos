import type { AccountUsage, DestinationAccount } from '@sozos/contracts'

/** A byte count as a number, floored at zero. */
function bytes(value: bigint | number): number {
  const count = typeof value === 'bigint' ? Number(value) : value
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
}

/**
 * An account as the figures the review shows.
 *
 * Free space is the indexer's own answer rather than the limit less what is
 * pinned: the two disagree while a delete is settling, and the answer that decides
 * whether an upload is admitted is the indexer's.
 */
export function destinationAccountOf(
  account: AccountUsage
): DestinationAccount {
  const lastUsedAt = account.lastUsed?.getTime()
  return {
    limitBytes: bytes(account.maxPinnedData),
    pinnedBytes: bytes(account.pinnedData),
    freeBytes: bytes(account.remainingStorage),
    ...(lastUsedAt === undefined ? {} : { lastUsedAt })
  }
}
