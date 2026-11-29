import { Link, useLocation } from 'react-router-dom'
import { useImportRun, useMigration } from '@/context'
import { driveLabel } from '@/lib/drive-names'
import { cn, formatBytes } from '@/lib/utils'
import { plural } from '@/lib/many'

/** What the frame counts: confirmations once a job has reported, else the selection. */
function countLine(
  confirmed: number | null,
  itemCount: number,
  totalBytes: number
): string {
  if (confirmed !== null) return `${confirmed} of ${itemCount} confirmed`
  if (itemCount === 0) return 'Nothing selected yet'
  return `${plural(itemCount, 'file', 'files')} · ${formatBytes(totalBytes)}`
}

/** One end of the import: its role, and the drive or app that answers to it. */
const endLink =
  'inline-flex items-baseline gap-1.5 min-w-0 no-underline text-ink-faint hover:[&>span:last-child]:underline hover:[&>span:last-child]:underline-offset-3'

/** The dot that says this end is chosen, written once for both ends. */
const endChosen =
  '[&>span:last-child]:before:inline-block [&>span:last-child]:before:size-1.5 [&>span:last-child]:before:rounded-full [&>span:last-child]:before:bg-accent-fill [&>span:last-child]:before:mr-1.5 [&>span:last-child]:before:align-middle'

const role = 'text-caption uppercase tracking-wide text-ink-faint'
const endName = 'max-w-[40vw] truncate font-semibold text-muted-foreground'

/**
 * The frame: one line that answers which drive, which app, how many files, and
 * how far the copy has got. It stays put while the step below changes, so the
 * steps read as parts of one import. Both ends are
 * links to the screen that owns them, which is how the way back stays in sight.
 */
export function ImportFrame() {
  const { sourceProvider, destinationWriter, selectedFiles } = useMigration()
  const { migrationPlan, progress } = useImportRun()
  const { pathname } = useLocation()
  // The welcome screen and the saved-import list are not part of an import in flight.
  if (pathname === '/' || pathname === '/saved-imports') return null
  const itemCount = migrationPlan?.itemCount ?? selectedFiles.length
  const totalBytes =
    migrationPlan?.totalSize ??
    selectedFiles.reduce((sum, file) => sum + file.size, 0)
  // Confirmations are the subject from the moment the job starts, including
  // when it finishes, pauses or is interrupted. Falling back to the selection
  // count there would read as if nothing had been copied. A progress snapshot
  // exists only once a job has reported one (started here, or restored from a
  // checkpoint), which is when counting copies is the right measure.
  const running = progress !== null
  const count = countLine(
    progress?.completedCount ?? null,
    itemCount,
    totalBytes
  )
  return (
    <nav
      data-slot="frame"
      className="sticky top-0 z-20 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border bg-background px-gutter py-2.25 text-xs leading-normal max-compact:py-2"
      aria-label="This import"
    >
      <Link className={cn(endLink, sourceProvider && endChosen)} to="/connect">
        <span className={role}>From</span>
        <span className={endName}>
          {sourceProvider ? driveLabel(sourceProvider.name) : 'No drive yet'}
        </span>
      </Link>
      <span className="text-ink-faint" aria-hidden="true">
        →
      </span>
      <Link
        className={cn(endLink, destinationWriter && endChosen)}
        to="/connect"
      >
        <span className={role}>To</span>
        <span className={endName}>
          {destinationWriter
            ? destinationWriter.getAppMeta().name
            : 'No Sia app yet'}
        </span>
      </Link>
      <span className="text-ink-faint max-compact:hidden" aria-hidden="true">
        ·
      </span>
      {running ? (
        <span className="text-ink-medium max-compact:basis-full">{count}</span>
      ) : (
        <Link
          className="text-ink-medium no-underline hover:text-ink-strong hover:underline hover:underline-offset-3 max-compact:basis-full"
          to={itemCount > 0 ? '/select-files' : '/connect'}
        >
          {count}
        </Link>
      )}
    </nav>
  )
}
