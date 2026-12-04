import type { ReactNode } from 'react'
import type { ByteTransferPlan, TransferProgress } from '@sozos/contracts'
import type { PreviewStates } from '@/lib/thumbnail-jobs'
import { RunControls } from './RunControls'
import { RunFileList } from './RunFileList'
import { RunSummary } from './RunSummary'
import type { RunCounts, RunPhase, PreviewCounts } from './run-figures'

/**
 * The run's card: one measure, one control, then the files it is counting.
 *
 * The order follows what a person reads first. What the run has done comes first:
 * one measure, because how big a commit is belongs to the group that carries it.
 * The control that interrupts the run comes next, where a button cannot be taken
 * for a caption of the measure above it. The list is last: it is the detail a
 * person reads once the headline says whether to look.
 *
 * Presentational on purpose: the screen reads the snapshot and hands this the
 * figures, so the card renders at any size of import without a running migration
 * behind it.
 */
export function RunCard({
  phase,
  counts,
  importCount,
  skipped,
  percent,
  bytesConfirmed,
  bytesTotal,
  rate,
  previews,
  slabBytes,
  items,
  isExecuting,
  pausing,
  progress,
  previewStates,
  groupedReplacements,
  onPause,
  onContinue,
  storage
}: {
  phase: RunPhase
  counts: RunCounts
  importCount: number
  skipped: number
  percent: number
  bytesConfirmed: number
  bytesTotal: number
  rate: number
  previews: PreviewCounts
  slabBytes: number
  items: ByteTransferPlan['items']
  isExecuting: boolean
  pausing: boolean
  progress: TransferProgress | null
  previewStates: PreviewStates
  /** Whether this destination commits a reviewed replacement with its own upload. */
  groupedReplacements: boolean
  onPause: () => void
  onContinue: () => void
  /** The destination's own figures, rendered under the counts. */
  storage?: ReactNode
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-pad shadow-panel">
      <RunSummary
        phase={phase}
        counts={counts}
        importCount={importCount}
        skipped={skipped}
        percent={percent}
        bytesConfirmed={bytesConfirmed}
        bytesTotal={bytesTotal}
        rate={rate}
        previews={previews}
        storage={storage}
      />
      <RunControls phase={phase} onPause={onPause} onContinue={onContinue} />
      <div className="my-6 h-px bg-line-soft" />
      <RunFileList
        items={items}
        isExecuting={isExecuting}
        pausing={pausing}
        progress={progress}
        previewStates={previewStates}
        slabBytes={slabBytes}
        groupedReplacements={groupedReplacements}
      />
    </div>
  )
}
