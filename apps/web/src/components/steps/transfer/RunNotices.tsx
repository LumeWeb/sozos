import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { plural } from '@/lib/many'
import { isStopped, RunPhase } from './run-figures'

/**
 * Everything the run has to say beyond a row and a count.
 *
 * These are the answers that must not be blurred into the list: an import that
 * could not be prepared, files nobody can confirm, one commit that failed as a
 * block, and files the destination said it did not write. Each says what is
 * known and what to do next, and none offers to retry or delete while a result is
 * unknown.
 */
export function RunNotices({
  phase,
  importCount,
  migrationError,
  unknown,
  blockFailure,
  onStartAnother,
  onDownloadReport
}: {
  phase: RunPhase
  importCount: number
  migrationError: string | null
  unknown: number
  blockFailure: { count: number; itemIds: string[] } | undefined
  onStartAnother: () => void
  /** Present when this tab measured the run, so there is a report to hand over. */
  onDownloadReport?: (() => void) | undefined
}) {
  const nothing = phase === RunPhase.Nothing
  // Every end of a run offers the next one, not only the good one: a person whose
  // copies are unconfirmed or still waiting is the one the notice tells to check
  // Sia before another attempt, and this is the press it is talking about.
  const finished = isStopped(phase)
  return (
    <>
      {migrationError && (
        <Alert variant="note" role="alert">
          <AlertDescription>{migrationError}</AlertDescription>
        </Alert>
      )}
      {nothing && (
        <Alert variant="instruction" role="status">
          <p>
            No import has started here. Choose files from your drive, review
            what will be copied, then start the import.
          </p>
        </Alert>
      )}
      {blockFailure && blockFailure.count > 0 && (
        <div
          data-slot="block-failure"
          className="flex items-start gap-3.5 border-t border-line-soft px-0.5 py-2.5 text-xs [&_b]:mb-0.75 [&_b]:block [&_b]:text-body [&_small]:block [&_small]:text-ink-faint"
        >
          <i
            className="mt-1 size-2.5 flex-none rounded-full bg-warn-line"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <b>
              {plural(blockFailure.count, 'file', 'files')} sent as one block
            </b>
            <small>
              They were packed into one Sia block, so none of them can be
              confirmed on its own. Check{' '}
              {blockFailure.count === 1 ? 'it' : 'them'} in your Sia app before
              another attempt.
            </small>
          </div>
        </div>
      )}
      {unknown > 0 && (
        <Alert variant="note" role="note">
          <AlertDescription>
            Reconnect to the same Sia account and check for the file before
            another attempt. Sozos won’t retry or delete it while the result is
            unknown.
          </AlertDescription>
        </Alert>
      )}
      {phase === RunPhase.Unconfirmed && (
        <Alert variant="note" role="note">
          <AlertDescription>
            The destination reported that these copies were not written, so
            nothing was stored for them. No file was retried.
          </AlertDescription>
        </Alert>
      )}
      {finished && importCount > 0 && (
        <div className="mt-6 flex flex-wrap gap-2.75">
          <Button variant="soft" size="app" onClick={onStartAnother}>
            Start another import
          </Button>
          {/* The report answers for the run that just ended, so it is offered
              where that run ends rather than in a screen of its own. */}
          {onDownloadReport && (
            <Button variant="plain" size="app" onClick={onDownloadReport}>
              Download performance report
            </Button>
          )}
        </div>
      )}
    </>
  )
}
