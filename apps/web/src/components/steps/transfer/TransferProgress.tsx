import { ItemState } from '@sozos/contracts'
import { useNavigate } from 'react-router-dom'
import { useImportRun, useMigration } from '@/context'
import { ImportStage } from '../ImportStage'
import { RunCard } from './RunCard'
import { RunNotices } from './RunNotices'
import { StorageLine } from './StorageLine'
import {
  accountOf,
  useDestinationAccount
} from '@/components/steps/review/use-destination-account'
import {
  countPreviews,
  countRun,
  leadFor,
  RunPhase,
  runPhase
} from './run-figures'
import { SIA_OPTIMAL_DATA_BYTES } from '@sozos/sia-storage'
import { groupsReplacements } from '@/lib/bins'
import { downloadPerfReport, hasPerfReport } from '@/lib/performance'

/**
 * The run screen: what the copy is doing, file by file, and the one control it
 * offers while it does it.
 *
 * This file is the screen and nothing else: the figures it reads off the
 * snapshot (`run-figures`), the counts (`RunSummary`), the controls
 * (`RunControls`), the rows (`RunFileList`) and the notices (`RunNotices`) each
 * own their answer, so a change to what a row says cannot move the headline.
 *
 * It keys off the presence of a progress snapshot: this repo's
 * `TransferProgress` holds observation only, and a snapshot exists exactly when
 * a job has reported one, started here or restored from a checkpoint. That fact
 * makes counting copies the right measure, and `isExecuting` distinguishes a run
 * in progress from one that is paused.
 */
export function TransferProgress() {
  const {
    migrationError,
    destinationWriter,
    importSpace,
    isExecuting,
    previewStates,
    dismissIncompleteMigration,
    pauseRequested,
    pauseImport,
    continueImport
  } = useMigration()
  const { progress, migrationPlan } = useImportRun()
  const navigate = useNavigate()
  const items = migrationPlan?.items ?? []
  const importItems = items.filter((item) => item.state !== ItemState.Skipped)
  const skipped = items.length - importItems.length
  const counts = countRun(importItems, isExecuting)
  const previews = countPreviews(
    Object.values(previewStates ?? {}).flatMap((sizes) => Object.values(sizes))
  )
  const phase = runPhase({
    isExecuting,
    hasSnapshot: progress !== null,
    pauseRequested,
    counts,
    // Every importable file committed: the copies are done, whatever else is.
    originalsComplete:
      importItems.length > 0 && counts.confirmed === importItems.length,
    previewIncomplete: previews.incomplete
  })
  const percent = importItems.length
    ? Math.round((counts.confirmed / importItems.length) * 100)
    : 0
  // Read when the screen opens, and read again once the copies are done: a figure
  // from before the run would describe an account the run has already changed.
  const account = accountOf(
    useDestinationAccount(
      destinationWriter,
      phase === RunPhase.Complete ? 1 : 0
    )
  )
  const destinationName = destinationWriter?.getAppMeta().name ?? 'Destination'
  const storage =
    account && phase !== RunPhase.Nothing ? (
      <StorageLine
        appName={destinationName}
        pinnedBytes={account.pinnedBytes}
        limitBytes={account.limitBytes}
        freedBytes={importSpace?.freedBytes ?? 0}
      />
    ) : undefined

  const notices = (
    <RunNotices
      phase={phase}
      importCount={importItems.length}
      migrationError={migrationError}
      unknown={counts.unknown}
      blockFailure={progress?.blockFailure}
      onStartAnother={() => {
        dismissIncompleteMigration()
        void navigate('/')
      }}
      // A tab that was measuring has the run's own report to hand over; one that
      // was not has nothing to offer and says nothing.
      onDownloadReport={hasPerfReport() ? downloadPerfReport : undefined}
    />
  )

  return (
    <ImportStage
      kicker="Import status"
      title="Your import."
      width="medium"
      region="run"
      // Present only when there is nothing to leave: a running copy is the leave
      // guard's question.
      back={
        phase === RunPhase.Nothing
          ? { label: '← Back to your files', to: '/select-files' }
          : undefined
      }
      lead={leadFor(phase)}
    >
      {phase === RunPhase.Nothing ? (
        notices
      ) : (
        <>
          <RunCard
            phase={phase}
            counts={counts}
            importCount={importItems.length}
            skipped={skipped}
            percent={percent}
            bytesConfirmed={progress?.bytesTransferred ?? 0}
            bytesTotal={progress?.totalBytes ?? migrationPlan?.totalSize ?? 0}
            rate={progress?.transferRate ?? 0}
            previews={previews}
            // A block is one slab's payload, not one bin: a bin holds four
            // slabs, so this is the payload of one block and not the packing
            // budget of a group.
            slabBytes={SIA_OPTIMAL_DATA_BYTES}
            items={items}
            isExecuting={isExecuting}
            groupedReplacements={groupsReplacements()}
            pausing={phase === RunPhase.Pausing}
            progress={progress}
            previewStates={previewStates}
            onPause={pauseImport}
            onContinue={continueImport}
            storage={storage}
          />
          {notices}
        </>
      )}
    </ImportStage>
  )
}
