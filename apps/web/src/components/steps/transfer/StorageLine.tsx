import { formatBytes } from '@/lib/utils'

/**
 * The account the run writes to, named under the run's own counts.
 *
 * It says what was free when the screen read the account, and what the copies it
 * replaced gave back — the two figures that explain a run that stops for space on
 * a destination nobody thought was full.
 */
export function StorageLine({
  appName,
  pinnedBytes,
  limitBytes,
  freedBytes
}: {
  appName: string
  pinnedBytes: number
  limitBytes: number
  /** Bytes the replacements gave back, as the review measured them. */
  freedBytes: number
}) {
  return (
    <p
      data-slot="run-storage"
      className="mt-2 flex flex-wrap gap-x-2.5 gap-y-1 text-xs leading-body tabular-nums text-ink-faint"
    >
      <span>
        <b className="font-bold text-ink-medium">{appName}</b> ·{' '}
        {formatBytes(pinnedBytes)} used of {formatBytes(limitBytes)}
      </span>
      {freedBytes > 0 && (
        <span>{formatBytes(freedBytes)} freed by replacements</span>
      )}
    </p>
  )
}
