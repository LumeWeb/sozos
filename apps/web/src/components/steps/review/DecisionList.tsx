import { useState, type ChangeEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { plural } from '@/lib/many'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { ChevronDown } from 'lucide-react'
import { DecisionControls } from './DecisionControls'
import {
  bulkActionKey,
  bulkActions,
  conflictBadges,
  replacePress
} from './decisions'
import {
  conflictGroups,
  DirectoryAnswer,
  type ConflictGroup
} from './conflicts'
import { Decision } from '@sozos/contracts'
import { ChoiceTone, type ReviewChoices } from './choices'
import { ROWS_PER_PAGE } from './rows'
import { conflictCsv } from './conflict-csv'
import { downloadFile } from '@/lib/download-file'

/** The words a folder's own answer carries. */
const GROUP_WORD: Record<DirectoryAnswer | 'open', string> = {
  [DirectoryAnswer.None]: '',
  [DirectoryAnswer.Skip]: 'skipped',
  [DirectoryAnswer.Replace]: 'set to replace',
  [DirectoryAnswer.Version]: 'set to add a version',
  open: ''
}

/**
 * The conflicts read as folders, with the bulk answer above them.
 *
 * An import that mostly exists in the destination produces one conflict per file,
 * so the list is folded into the folders the person actually chose: one line per
 * folder with its count, one answer that covers the folder, and the paths inside it
 * only when somebody expands it. Nothing is removed by grouping — the count still
 * says how many paths need an answer, and the folder says which ones.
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
  /**
   * The replace question, and what it is about.
   *
   * A folder's press marks as many files as the bulk press, so both come through
   * here: `all` for the bulk answer, the folder's own undecided paths for a folder.
   */
  const [replacing, setReplacing] = useState<
    { paths: readonly string[] } | 'all' | null
  >(null)
  const groups = conflictGroups(rows, choices)
  const [opened, setOpened] = useState<readonly string[]>([])
  /** What a folder's expanded list is narrowed to, per folder. */
  const [finding, setFinding] = useState<Record<string, string>>({})
  /** How many of a folder's paths are mounted, per folder. */
  const [revealed, setRevealed] = useState<Record<string, number>>({})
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
      {(rows.length > 0 || actions.length > 0) && (
        <div className="mt-3 flex flex-wrap gap-2.75">
          {rows.length > 0 && (
            // A list this long is read in a spreadsheet, or it is not read: the
            // export is the same list with the answer each path holds.
            <Button
              variant="plain"
              size="sm"
              onClick={() =>
                downloadFile(
                  'sozos-conflicts.csv',
                  conflictCsv(rows, { ...choices, stale }),
                  // The charset is stated for the reader that trusts the type rather
                  // than the mark at the head of the file.
                  'text/csv;charset=utf-8'
                )
              }
            >
              Download the list ({rows.length})
            </Button>
          )}
          {actions.map((action) => (
            <Button
              key={bulkActionKey(action)}
              variant={action.variant}
              size="sm"
              disabled={busy}
              onClick={() =>
                action.confirms
                  ? setReplacing('all')
                  : void choices.chooseAll(action.decision, action.undoes)
              }
            >
              {action.label}
            </Button>
          ))}
        </div>
      )}
      <ul className="mt-3 list-none p-0">
        {groups.map((group) => {
          const open = opened.includes(group.directory)
          // The find field is only there for a folder that does not fit one page, so
          // a narrowing is only read while it can be seen and cleared.
          const canFind = group.paths.length > ROWS_PER_PAGE
          const found = canFind ? (finding[group.directory] ?? '') : ''
          const paths = found
            ? group.paths.filter((path) => path.includes(found))
            : group.paths
          const shown = paths.slice(
            0,
            revealed[group.directory] ?? ROWS_PER_PAGE
          )
          return (
            <li key={group.directory} data-slot="conflict-group">
              <div className="flex flex-col items-stretch gap-2 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                <Button
                  variant="plain"
                  size="sm"
                  aria-expanded={open}
                  className="justify-start"
                  onClick={() =>
                    setOpened((held) => toggle(held, group.directory))
                  }
                >
                  <ChevronDown
                    size={14}
                    aria-hidden="true"
                    className={
                      open
                        ? 'rotate-180 transition-transform'
                        : 'transition-transform'
                    }
                  />
                  <span className="min-w-0 break-all font-bold">
                    {group.directory}
                  </span>
                  <span className="text-ink-faint">{holding(group)}</span>
                </Button>
                <DirectoryAnswers
                  group={group}
                  choices={choices}
                  onReplace={() => setReplacing({ paths: group.unanswered })}
                />
              </div>
              {open && (
                <div className="mb-2 ml-5.5 grid gap-2">
                  {canFind && (
                    <Input
                      type="search"
                      value={found}
                      aria-label={`Find a file in ${group.directory}`}
                      placeholder="Find a file in this folder"
                      onChange={(event: ChangeEvent<HTMLInputElement>) =>
                        setFinding((held) => ({
                          ...held,
                          [group.directory]: event.target.value
                        }))
                      }
                    />
                  )}
                  <ul className="list-none p-0">
                    {shown.map((path) => (
                      <li
                        key={path}
                        data-slot="conflict-row"
                        className="flex flex-col items-stretch gap-2 py-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                      >
                        <span className="min-w-0 break-all">
                          {path}
                          {conflictBadges(path, choices).map((badge) => (
                            <strong key={badge}> · {badge}</strong>
                          ))}
                        </span>
                        <DecisionControls path={path} choices={choices} />
                      </li>
                    ))}
                  </ul>
                  {paths.length > shown.length && (
                    // A folder of thousands is mounted a page at a time: one render
                    // of every row would block the dialog it is drawn in.
                    <Button
                      variant="plain"
                      size="sm"
                      className="justify-self-start"
                      onClick={() =>
                        setRevealed((held) => ({
                          ...held,
                          [group.directory]:
                            (held[group.directory] ?? ROWS_PER_PAGE) +
                            ROWS_PER_PAGE
                        }))
                      }
                    >
                      Show{' '}
                      {Math.min(ROWS_PER_PAGE, paths.length - shown.length)}{' '}
                      more
                    </Button>
                  )}
                  {paths.length === 0 && (
                    <p className="text-ink-faint">
                      No file in this folder matches that.
                    </p>
                  )}
                </div>
              )}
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
      <Dialog
        open={replacing !== null}
        onOpenChange={(open) => {
          if (!open) setReplacing(null)
        }}
      >
        <DialogContent showCloseButton={false} data-slot="replace-all-confirm">
          <DialogHeader>
            <DialogTitle>
              Replace{' '}
              {plural(
                replacing === 'all'
                  ? unresolved.length
                  : (replacing?.paths.length ?? 0),
                'file',
                'files'
              )}
              ?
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
            <Button variant="outline" onClick={() => setReplacing(null)}>
              Not now
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                const answer = replacePress(replacing)
                setReplacing(null)
                // A press that arrives after the question cleared answers nothing:
                // reading it as "everything" would replace the whole import.
                if (answer === null) return
                if ('all' in answer) void choices.chooseAll(Decision.Replace)
                else void choices.choosePaths(answer.paths, Decision.Replace)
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

/** Adds or removes one folder from the expanded list. */
function toggle(held: readonly string[], directory: string): readonly string[] {
  return held.includes(directory)
    ? held.filter((entry) => entry !== directory)
    : [...held, directory]
}

/** What a folder holds, in the words the row prints. */
function holding(group: ConflictGroup): string {
  const parts = [`${group.paths.length} files`]
  if (group.unresolved > 0) parts.push(`${group.unresolved} to resolve`)
  for (const answer of [
    DirectoryAnswer.Skip,
    DirectoryAnswer.Replace,
    DirectoryAnswer.Version
  ]) {
    const count = group[countOf(answer)]
    if (count > 0) parts.push(`${count} ${GROUP_WORD[answer]}`)
  }
  return parts.join(' · ')
}

function countOf(
  answer: DirectoryAnswer
): 'skipped' | 'replaced' | 'versioned' {
  if (answer === DirectoryAnswer.Skip) return 'skipped'
  if (answer === DirectoryAnswer.Replace) return 'replaced'
  return 'versioned'
}

/**
 * The one answer a folder can be given as a whole.
 *
 * Offered only for what the folder still holds undecided, because a folder half
 * answered needs the answer the rest of it gets, not a second press for what was
 * already said.
 */
function DirectoryAnswers({
  group,
  choices,
  onReplace
}: {
  group: ConflictGroup
  choices: ReviewChoices
  /** Asks the same replace question the bulk press asks. */
  onReplace: () => void
}) {
  if (group.unresolved === 0) return null
  const undecided = group.unanswered
  const answers: { decision: Decision; label: string; asks?: boolean }[] = [
    { decision: Decision.Skip, label: `Skip ${undecided.length} here` }
  ]
  if (choices.capabilities.replace)
    answers.push({
      decision: Decision.Replace,
      label: `Replace ${undecided.length} here`,
      asks: true
    })
  if (choices.capabilities.version)
    answers.push({
      decision: Decision.Version,
      label: `Add ${undecided.length} as versions`
    })
  return (
    <span className="flex flex-wrap gap-1.75">
      {answers.map((answer) => (
        <Button
          key={answer.decision}
          variant="plain"
          size="sm"
          disabled={choices.busy}
          onClick={() =>
            answer.asks
              ? onReplace()
              : void choices.choosePaths(undecided, answer.decision)
          }
        >
          {answer.label}
        </Button>
      ))}
    </span>
  )
}
