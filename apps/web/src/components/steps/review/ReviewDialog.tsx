import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getLogger } from '@logtape/logtape'
import { messageOf } from '@sozos/contracts'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Alert } from '@/components/ui/alert'
import { ReviewRefusal } from './ReviewRefusal'
import { useMigration } from '@/context'
import { driveLabel } from '@/lib/drive-names'
import { many } from '@/lib/many'
import { InventoryState } from '@/lib/review-inventory'
import { groupsReplacements } from '@/lib/bins'
import { importFit } from '@/lib/import-fit'
import { accountOf, useDestinationAccount } from './use-destination-account'
import { railsInFlight } from '@/lib/lanes'
import { ReviewSummary } from './ReviewSummary'
import { StorageUse } from './StorageUse'
import { ReviewItemRows } from './ReviewItemRows'
import { DecisionList } from './DecisionList'
import { useReviewChoices } from './choices'
import { PreviewChoice } from './PreviewChoice'
import { ReviewNotices } from './ReviewNotices'
import { loadActivity } from './load'
import {
  CHECKING,
  PreparationState,
  READY,
  type Preparation
} from './preparation'
import { ReviewActivity } from './ReviewActivity'
import type { ChoiceActivity } from './choices'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useReviewRun } from './use-review-run'
import { useDestinationInventory } from './use-destination-inventory'
import { reviewFacts } from './facts'
import { countSentence, importCounts } from './counts'
import {
  ReviewMode,
  reviewMode,
  REVIEW_MODE_COPY,
  startBlocked,
  startLabel
} from './mode'
import { StartConfirmDialog } from './StartConfirmDialog'
import { FinishConfirmDialog } from './FinishConfirmDialog'

/**
 * The pause between picking files and copying them.
 *
 * Three things have to be true before the start button may work, and each one is
 * a separate read: the plan exists (review prepared it), the accounts still
 * answer as the plan recorded them, and the destination has been looked at so
 * that a file already there is a question. The order matters: a destination
 * check before there is a plan has nothing to check, and the button says so by
 * staying disabled.
 *
 * The totals, the rows, the conflict choices and the two questions that end the
 * review each own a reason to change and live beside this file; what is left
 * here is the sequence of reads and the one press that ends them. Nothing is
 * written until that press.
 */

/**
 * The review's own failures.
 *
 * A preparation that failed is shown to the person as the reason it gave, and the
 * same reason goes to the log: the sentence on screen is the only other record, and
 * a report of it can name nothing that a person could act on.
 */
const log = getLogger(['sozos', 'app', 'ui'])

export function ReviewDialog({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const {
    sourceProvider,
    destinationWriter,
    selectedFiles,
    engine,
    isResuming,
    isPreviewResuming,
    migrationPlan,
    setTransferPlan,
    prepareMigration,
    startMigration,
    finishReview,
    startAnswer,
    setImportSpace
  } = useMigration()
  const mode = reviewMode({ isResuming, isPreviewResuming })
  const copy = REVIEW_MODE_COPY[mode]
  // Reading the plan and the accounts is one question with three answers. The
  // answer carries the ask it belongs to, so a different ask reads as unanswered
  // until its own read answers: asking, answered, or refused with the reason.
  const [answer, setAnswer] = useState<{
    asked: () => Promise<void>
    preparation: Preparation
  } | null>(null)
  let preparation: Preparation = CHECKING
  if (isResuming) preparation = READY
  else if (answer?.asked === prepareMigration) preparation = answer.preparation
  const checking = preparation.state === PreparationState.Checking
  const bindingError =
    preparation.state === PreparationState.Failed ? preparation.message : null
  const [inspectionVersion, setInspectionVersion] = useState(0)
  // Starting a copy is the press this whole screen exists for, so it asks once
  // more, in a sentence that says what will happen.
  const [confirmOpen, setConfirmOpen] = useState(false)
  // Finishing spends the reminder, so it is asked in a sentence that says which
  // of the two situations this is: nothing was copied, or nothing is left to.
  const [finishOpen, setFinishOpen] = useState(false)
  const writer = destinationWriter

  // The press that asks for the review again and the effect that asks on arrival are
  // one ask: the last one made is the one whose answer is shown, so a retry's failure
  // does not race the answer it replaced.
  const asked = useRef(0)
  const ask = useCallback(() => {
    const generation = ++asked.current
    void prepareMigration().then(
      () => {
        if (asked.current === generation)
          setAnswer({ asked: prepareMigration, preparation: READY })
      },
      (cause: unknown) => {
        if (asked.current !== generation) return
        log.warning('a review could not be prepared: {reason}', {
          reason: `${cause instanceof Error ? cause.name : 'Error'}: ${messageOf(cause)}`
        })
        setAnswer({
          asked: prepareMigration,
          preparation: {
            state: PreparationState.Failed,
            message: messageOf(cause)
          }
        })
      }
    )
  }, [prepareMigration])

  useEffect(() => {
    if (isResuming) return
    ask()
  }, [isResuming, ask])

  // Asking again clears the refusal first, so the screen says it is preparing rather
  // than leaving the last reason up while a new answer is on its way.
  const askAgain = useCallback(() => {
    setAnswer(null)
    ask()
  }, [ask])

  // The same press that asks the destination for another check asks the account
  // again: a person who freed the space the refusal named would otherwise stay
  // refused until the review remounted.
  const space = useDestinationAccount(destinationWriter, inspectionVersion)
  const inventory = useDestinationInventory({
    plan: migrationPlan,
    writer: destinationWriter,
    // A preview resume writes nothing over an original, so reading what the
    // destination holds would describe work that will not happen.
    ready: !checking && !bindingError && !isPreviewResuming,
    version: inspectionVersion
  })

  const files = isResuming
    ? (migrationPlan?.items.map((item) => item.selection.file) ?? [])
    : selectedFiles
  const choices = useReviewChoices({
    plan: migrationPlan,
    coordinator: engine,
    writer,
    observed: inventory.matches,
    onPlan: setTransferPlan
  })
  const facts = reviewFacts(migrationPlan, inventory.matches)
  const counts = importCounts(facts, choices)
  // What this run needs against what the account can hold. Measured here because
  // only the review has the destination's answer with each replaced copy's size.
  const account = accountOf(space)
  const fit = useMemo(
    () =>
      migrationPlan && account
        ? importFit({
            items: migrationPlan.items,
            observed: inventory.matches,
            account,
            groupedReplacements: groupsReplacements(),
            rails: railsInFlight()
          })
        : null,
    [account, migrationPlan, inventory.matches]
  )
  useEffect(() => {
    setImportSpace(fit)
  }, [fit, setImportSpace])
  // Finishing means nothing is left to copy. A preview resume has previews left
  // even though every original is confirmed, so it is never finished. A plan with
  // nothing runnable has nothing to start either — the start press is disabled for
  // want of a file — so finishing is the only way to close a review whose reminder
  // would otherwise stay for good.
  const finishable =
    mode !== ReviewMode.Previews &&
    !facts.runnable.length &&
    (facts.settled || facts.blocked > 0)
  // Two owners, one answer. The sessions and the plan are refused by the
  // context, which knows them and says so in one sentence; the destination
  // check and the conflicts are refused here, where they are drawn. Both are
  // shown somewhere on this screen, so a disabled button never leaves the
  // person guessing.
  const viewReady =
    preparation.state === PreparationState.Ready &&
    (isPreviewResuming || inventory.state === InventoryState.Ready) &&
    !choices.busy &&
    !choices.unresolved.length &&
    !choices.stale.length &&
    (!choices.replaced.length ||
      choices.capabilities.replace ||
      !facts.runnable.length)
  const ready = startAnswer.ok && viewReady
  const destination = destinationWriter?.getAppMeta().name ?? 'your Sia app'

  const run = useReviewRun({
    ready,
    finishable,
    start: async () => {
      await startMigration()
    },
    finish: finishReview,
    onFinished: () => onOpenChange(false)
  })

  // The two presses that take time, in one place: a choice is a round trip to
  // the destination, and starting is a check of both accounts before the first
  // block. Only one of them is ever running, because a choice press is refused
  // while the review is busy and vice versa.
  const starting: ChoiceActivity = {
    title: 'Starting your import',
    detail: 'Checking both accounts, then the first block.'
  }
  // A press outranks the dialog's own reads: only one of them is ever running,
  // and the one the person just caused is the one they are waiting for.
  const activity =
    choices.activity ??
    (run.busy ? starting : loadActivity(checking, files.length, inventory))

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && choices.busy) return
        onOpenChange(next)
      }}
    >
      {/* No close button: this dialog's answers are in its footer, and a third
          way out would be a third thing to explain. The body is the only part
          that scrolls: a review with forty conflicts is taller than the
          viewport, and the buttons that end it must not be the thing that
          scrolls away. */}
      <DialogContent
        data-slot="review-dialog"
        showCloseButton={false}
        className="grid max-h-[92vh] w-full max-w-dialog grid-rows-[auto_minmax(0,1fr)_auto] gap-3 overflow-hidden sm:max-w-dialog"
      >
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>
            Check your choices below. Nothing will be copied until you confirm.
          </DialogDescription>
        </DialogHeader>

        <ScrollArea className="-mx-4 min-h-0">
          <div className="flex flex-col gap-3 px-4">
            <ReviewNotices
              bindingError={bindingError}
              inventory={inventory}
              unreadable={facts.unreadablePaths}
              onRetry={() => setInspectionVersion((version) => version + 1)}
              onPrepare={askAgain}
            />

            {migrationPlan && (
              // The counts describe a plan. Before one exists the screen is preparing
              // it, and "0 to copy" would describe a selection of thousands as empty.
              <p
                data-slot="import-counts"
                className="text-xs leading-body text-ink-medium"
              >
                {countSentence(counts)}
              </p>
            )}

            <ReviewSummary
              plan={migrationPlan}
              files={files}
              groupedReplacements={groupsReplacements()}
              sourceName={
                sourceProvider
                  ? driveLabel(sourceProvider.name)
                  : 'Not connected'
              }
              destinationName={
                destinationWriter?.getAppMeta().name ?? 'Not connected'
              }
            />

            {account && fit && (
              <StorageUse
                account={account}
                fit={fit}
                replaced={choices.replaced.length}
                appName={destination}
              />
            )}

            {/* Previews are asked for once, before the first copy. A resumed import
            was already asked; asking again reads as a new decision about work
            that is already half done. */}
            {!isResuming && <PreviewChoice />}

            {isPreviewResuming && (
              <Alert variant="note" role="note">
                <p>
                  Your original files are already confirmed. Sozos may read
                  eligible images again to finish previews. It won’t copy the
                  original files again. A preview with an uncertain result won’t
                  be retried.
                </p>
              </Alert>
            )}

            {mode === ReviewMode.Resume && (
              <Alert variant="note" role="note">
                <p>
                  {many(facts.completed, 'file')} confirmed · {facts.skipped}{' '}
                  skipped · {facts.runnable.length} waiting for review.{' '}
                  {facts.blocked > 0 && (
                    <>
                      {many(facts.blocked, 'file')}{' '}
                      {facts.blocked === 1 ? 'needs' : 'need'} checking, and
                      Sozos won’t copy {facts.blocked === 1 ? 'it' : 'them'}{' '}
                      again on its own.{' '}
                    </>
                  )}
                  Before copying any remaining files, Sozos checks your accounts
                  and file locations again.
                </p>
              </Alert>
            )}

            <DecisionList
              choices={choices}
              existingCount={facts.collided}
              unobstructedCount={facts.unobstructed}
              paused={inventory.state !== InventoryState.Ready}
            />

            <ReviewItemRows plan={migrationPlan} files={files} />

            <Alert variant="note" role="note">
              <p>
                Sozos checks your drive, app and file choices before starting,
                then checks the destination before each file. Another device
                could add a file after a check. Keep this tab open. If a copy is
                interrupted, check your Sia app before trying again.
              </p>
            </Alert>

            {run.error && (
              <p role="alert" data-slot="review-error">
                {run.error}. Nothing was copied.
              </p>
            )}

            {!startAnswer.ok && <ReviewRefusal reason={startAnswer.reason} />}
          </div>
        </ScrollArea>

        <ReviewActivity activity={activity} />

        <DialogFooter>
          <Button
            variant="plain"
            size="app"
            disabled={run.busy || choices.busy}
            onClick={() => onOpenChange(false)}
          >
            Change selection
          </Button>
          {finishable && (
            <Button
              size="app"
              disabled={run.busy || choices.busy}
              onClick={() => setFinishOpen(true)}
            >
              Finish review
            </Button>
          )}
          {!finishable && (
            <Button
              size="app"
              disabled={startBlocked(mode, {
                ready,
                running: run.busy,
                pending: facts.runnable.length,
                unanswered: counts.unanswered
              })}
              onClick={() => setConfirmOpen(true)}
            >
              {startLabel(copy.start, counts)}
            </Button>
          )}
        </DialogFooter>

        <FinishConfirmDialog
          open={finishOpen}
          onOpenChange={setFinishOpen}
          completed={facts.completed}
          skipped={facts.skipped}
          blocked={facts.blocked}
          busy={run.busy}
          onConfirm={() => {
            setFinishOpen(false)
            run.complete()
          }}
        />

        <StartConfirmDialog
          mode={mode}
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          pending={facts.runnable.length}
          replacing={counts.replace}
          destination={destination}
          busy={run.busy}
          onConfirm={() => {
            setConfirmOpen(false)
            run.begin()
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
