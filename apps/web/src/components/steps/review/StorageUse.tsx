import type { CSSProperties } from 'react'
import type { DestinationAccount } from '@sozos/contracts'
import type { ImportFit } from '@/lib/import-fit'
import { formatBytes } from '@/lib/utils'
import { plural } from '@/lib/many'

/**
 * What the account holds, and what this import will take of it.
 *
 * Two figures and one bar, because that is the whole question: how much is free,
 * and will the import fit in it. The bar is drawn against the account's limit with
 * the pinned space already in it and the import's highest point beside it, so the
 * answer is visible before it is read.
 *
 * A refusal is stated where the numbers are. The start press says the same thing
 * in one sentence, and a person who reads it here does not have to press to find
 * out why nothing happens.
 */
export function StorageUse({
  account,
  fit,
  replaced,
  appName
}: {
  account: DestinationAccount
  fit: ImportFit
  /** How many reviewed files replace an existing copy. */
  replaced: number
  /** The connected app's own name, as the session reports it. */
  appName: string
}) {
  // The bar is drawn against the larger of the limit and what the run would pin, so
  // an import that overruns the account reaches the end of the track instead of
  // looking like an exact fit.
  const scale = Math.max(
    account.limitBytes,
    fit.pinnedBytes + fit.neededBytes,
    1
  )
  const pinnedPercent = percentOf(fit.pinnedBytes, scale)
  const importPercent = percentOf(fit.neededBytes, scale)
  return (
    <section
      data-slot="storage-use"
      aria-label={`Your ${appName} storage`}
      className="mb-4.5 rounded-note border border-line-soft bg-panel-soft px-3.5 py-3"
    >
      <div className="flex items-baseline justify-between gap-2.5">
        <span className="text-state font-extrabold tracking-label text-ink-faint uppercase">
          Your {appName} storage
        </span>
        <span
          data-slot="storage-figures"
          className="text-sm tabular-nums text-ink-medium"
        >
          <b className="font-bold text-ink-strong">
            {formatBytes(fit.pinnedBytes)} used
          </b>{' '}
          of {formatBytes(account.limitBytes)}
        </span>
      </div>
      <div
        className="my-2 flex h-1 overflow-hidden rounded-full bg-accent-surface"
        role="img"
        aria-label={`${formatBytes(fit.pinnedBytes)} pinned, ${formatBytes(fit.neededBytes)} needed by this import, ${formatBytes(fit.freeBytes)} free`}
      >
        {/* Computed widths travel as named values, so the drawing stays a theme
            concern with a name rather than a number in an inline style. */}
        <i
          className="block h-full w-[var(--pinned-width)] shrink-0 bg-accent-line-soft"
          style={{ '--pinned-width': `${pinnedPercent}%` } as CSSProperties}
        />
        <i
          data-slot="storage-import"
          className="block h-full w-[var(--import-width)] shrink-0 bg-accent-fill"
          style={{ '--import-width': `${importPercent}%` } as CSSProperties}
        />
      </div>
      {fit.fits ? (
        <p data-slot="storage-note" className="m-0 text-xs leading-body">
          This import needs {formatBytes(fit.neededBytes)} in blocks.{' '}
          <ReplacementNote replaced={replaced} freedBytes={fit.freedBytes} />
        </p>
      ) : (
        <p
          data-slot="storage-shortfall"
          role="alert"
          className="m-0 text-xs leading-body text-warn-ink"
        >
          This import needs {formatBytes(fit.shortBytes)} more than the account
          has free. Free that much in your {appName} app, or skip files in the
          review.
        </p>
      )}
    </section>
  )
}

/** What the replacements give back, said only when there are replacements. */
function ReplacementNote({
  replaced,
  freedBytes
}: {
  replaced: number
  freedBytes: number
}) {
  if (!replaced) return null
  if (!freedBytes)
    return (
      <>
        The {plural(replaced, 'replaced file', 'replaced files')} go first; a
        copy that shared its block frees nothing until that block is empty.
      </>
    )
  return (
    <>
      The {plural(replaced, 'replaced file', 'replaced files')} go first, and
      their old copies free {formatBytes(freedBytes)} as they land.
    </>
  )
}

function percentOf(bytes: number, scale: number): number {
  if (!(bytes > 0)) return 0
  return Math.round(Math.min(100, (bytes / scale) * 100) * 100) / 100
}
