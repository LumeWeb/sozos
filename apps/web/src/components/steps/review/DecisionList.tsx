import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { plural } from '@/lib/many'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DecisionControls } from './DecisionControls'
import { bulkActionKey, bulkActions, conflictBadges } from './decisions'
import { Decision } from '@sozos/contracts'
import { ChoiceTone, type ReviewChoices } from './review-choices'

/**
 * The conflicts, one row each, with the bulk answer above them.
 *
 * The count is the argument: a list of forty undecided files is a reason to
 * leave the review, so the same answer for all of them is offered above the
 * rows. Nothing here is hidden behind a filter: the
 * prototype's search box and pager existed for hundreds of rows, and a review that
 * large needs a different screen.
 */
export function DecisionList({
  choices,
  existingCount,
  unobstructedCount,
  paused
}: {
  choices: ReviewChoices
  existingCount: number
  unobstructedCount: number
  /** The destination check is not ready, so saved paths cannot be re-confirmed. */
  paused: boolean
}) {
  const {
    unresolved,
    skipped,
    replaced,
    versioned,
    stale,
    capabilities,
    busy
  } = choices
  const rows = [
    ...new Set([...unresolved, ...skipped, ...replaced, ...versioned])
  ]
  const actions = bulkActions({
    unresolved: unresolved.length,
    skipped: skipped.length,
    replaced: replaced.length,
    canReplace: capabilities.replace
  })
  const [replaceAllOpen, setReplaceAllOpen] = useState(false)
  if (!existingCount && !rows.length) return null
  return (
    <section
      data-slot="review-conflicts"
      role="group"
      aria-label="Resolve existing files"
      className="my-4.75 rounded-note border-l-3 border-l-warn-line bg-panel-soft px-4 py-3.25 text-xs leading-body text-ink-medium"
    >
      <h2 className="mb-2.25 font-sans text-title font-bold tracking-title text-ink-strong">
        Files already in the destination
      </h2>
      <p>
        Choose what to do with each file. Matching names or sizes don’t mean the
        contents are identical.
      </p>
      {!capabilities.replace && (
        <p>
          This destination can’t replace an existing file yet.{' '}
          {capabilities.version
            ? 'You can skip it, change your selection, or add another version.'
            : 'Skip it or change your selection.'}
        </p>
      )}
      {capabilities.replace && (
        <p>
          Replacing a file saves the new copy first, then removes the copy you
          chose. Older versions stay. If anything goes wrong, check your app
          before trying again.
        </p>
      )}
      <ul
        className="mt-3 mb-3 flex flex-wrap gap-1.75"
        aria-label="Conflict counts"
      >
        <li data-slot="count-skipped">{skipped.length} skipped</li>
        <li data-slot="count-unresolved" role="status">
          {unresolved.length} to resolve
        </li>
        <li>{unobstructedCount} with no matching location found</li>
        {replaced.length > 0 && (
          <li data-slot="count-replaced">{replaced.length} set to replace</li>
        )}
        {versioned.length > 0 && (
          <li data-slot="count-versioned">
            {versioned.length} set to add a version
          </li>
        )}
      </ul>
      {paused && (
        <p className="text-xs leading-body text-ink-faint">
          These paths are from the last check. Choices are paused until the
          destination confirms them again.
        </p>
      )}
      {actions.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2.75">
          {actions.map((action) => (
            <Button
              key={bulkActionKey(action)}
              variant={action.variant}
              size="sm"
              disabled={busy}
              onClick={() =>
                action.confirms
                  ? setReplaceAllOpen(true)
                  : void choices.chooseAll(action.decision, action.undoes)
              }
            >
              {action.label}
            </Button>
          ))}
        </div>
      )}
      <ul className="mt-3 list-none p-0">
        {rows.map((path) => {
          const badges = conflictBadges(path, choices)
          return (
            <li
              key={path}
              data-slot="conflict-row"
              className="flex flex-col items-stretch gap-2 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
            >
              <span className="min-w-0 break-all">
                {path}
                {badges.map((badge) => (
                  <strong key={badge}> · {badge}</strong>
                ))}
              </span>
              <DecisionControls path={path} choices={choices} />
            </li>
          )
        })}
      </ul>
      {!!unresolved.length && (
        <p role="alert">
          Resolve the remaining conflicts before importing. No existing file
          will be changed without your choice.
        </p>
      )}
      {!!stale.length && (
        <p role="alert">
          The file you chose to replace wasn’t found in this check. Undo your
          choice and review it again.
        </p>
      )}
      {choices.result?.tone === ChoiceTone.Error && (
        <p role="alert" data-slot="decision-error">
          {choices.result.message}. Nothing was copied.
        </p>
      )}
      {choices.result?.tone === ChoiceTone.Ok && (
        <p role="status" data-slot="decision-notice">
          {choices.result.message}
        </p>
      )}
      <Dialog open={replaceAllOpen} onOpenChange={setReplaceAllOpen}>
        <DialogContent showCloseButton={false} data-slot="replace-all-confirm">
          <DialogHeader>
            <DialogTitle>
              Replace {plural(unresolved.length, 'file', 'files')}?
            </DialogTitle>
            <DialogDescription
              render={<div className="flex flex-col gap-2.5" />}
            >
              <p>
                Sozos will save each new copy before removing the existing file
                you reviewed.
              </p>
              <p>
                Both copies can be left behind if something goes wrong. Older
                versions stay.
              </p>
              {skipped.length > 0 && (
                <p>
                  {plural(
                    skipped.length,
                    'skipped file stays',
                    'skipped files stay'
                  )}{' '}
                  skipped.
                </p>
              )}
              <p>
                This only saves your choices. Nothing will be copied until you
                confirm the import.
              </p>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReplaceAllOpen(false)}>
              Not now
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                setReplaceAllOpen(false)
                void choices.chooseAll(Decision.Replace)
              }}
            >
              Set to replace
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
