import type { ReactNode } from 'react'
import { Progress } from '@/components/ui/progress'
import { formatBytes } from '@/lib/utils'
import { plural } from '@/lib/many'
import { headlineFor } from './run-figures'
import { RunPhase, type PreviewCounts, type RunCounts } from './run-figures'
import { Measure } from './Measure'

/**
 * How far the copy has got, in the four things a person counts.
 *
 * Files are the unit that can fail on its own, so files are the measure: the
 * pills name each answer, and the bar counts only the copies the destination
 * confirmed. Bytes sit beside them as the one number that says how much has moved;
 * the bar's count comes from the destination alone.
 *
 * A count pill is the same box in five states, and each state names its own tone
 * in full. The base cannot carry a colour: two utilities for one property are
 * resolved by the order Tailwind emits them, not by the order they are written, so
 * a base background would beat the confirmed and importing tones.
 */
const PILL_CLASS =
  'rounded-full border px-2.5 py-1.25 text-xs leading-row tabular-nums'
const PILL_TONE_CLASSES = {
  plain: 'border-line-strong bg-panel-soft text-accent-ink',
  confirmed:
    'border-line-strong bg-accent-surface-soft text-accent-ink font-bold',
  importing: 'border-accent-line bg-accent-surface text-accent-ink font-bold',
  warning: 'border-warn-line bg-warn-strong text-warn-ink font-bold',
  muted: 'border-line-strong bg-panel-sunken text-ink-faint'
} as const

export function RunSummary({
  phase,
  counts,
  importCount,
  skipped,
  percent,
  bytesConfirmed,
  bytesTotal,
  rate,
  previews,
  storage
}: {
  phase: RunPhase
  counts: RunCounts
  importCount: number
  skipped: number
  percent: number
  bytesConfirmed: number
  bytesTotal: number
  /** Bytes per second, as the engine measured it; zero means it has not. */
  rate: number
  previews: PreviewCounts
  /** What the destination can hold, when it answered. */
  storage?: ReactNode
}) {
  return (
    <>
      <h2 className="mt-6.5 mb-2.25 font-sans text-title font-bold tracking-title">
        {/* The heading belongs to whatever the run is doing now; the counts
            under it never change subject. */}
        {headlineFor(phase, counts, previews)}
      </h2>
      <ul
        className="mt-3 mb-1 flex list-none flex-wrap gap-1.75 p-0"
        aria-label="File status counts"
      >
        <li
          className={`${PILL_CLASS} ${counts.confirmed ? PILL_TONE_CLASSES.confirmed : PILL_TONE_CLASSES.muted}`}
        >
          {counts.confirmed} confirmed
        </li>
        <li
          className={`${PILL_CLASS} ${counts.importing ? PILL_TONE_CLASSES.importing : PILL_TONE_CLASSES.muted}`}
        >
          {counts.importing} importing
        </li>
        <li
          className={`${PILL_CLASS} ${counts.unknown ? PILL_TONE_CLASSES.warning : PILL_TONE_CLASSES.muted}`}
        >
          {counts.unknown} need checking
        </li>
        <li
          className={`${PILL_CLASS} ${counts.pending ? PILL_TONE_CLASSES.plain : PILL_TONE_CLASSES.muted}`}
        >
          {counts.pending} waiting
        </li>
        {skipped > 0 && (
          <li className={`${PILL_CLASS} ${PILL_TONE_CLASSES.plain}`}>
            {skipped} skipped
          </li>
        )}
      </ul>
      {storage}
      {phase === RunPhase.Pausing && (
        <p className="text-xs leading-body text-ink-faint" role="status">
          {counts.stillCopying === 1
            ? '1 file is still copying. Sozos finishes it before pausing, because a copy stopped part-way can’t be confirmed.'
            : `${counts.stillCopying} files are still copying. Sozos finishes them before pausing, because a copy stopped part-way can’t be confirmed.`}
        </p>
      )}
      <Measure
        name="Confirmed files"
        value={`${counts.confirmed} of ${importCount}`}
        question="What confirmed means for a file"
        explanation="A file counts once Sia has stored it and confirmed the copy. Files are copied in batches, so the number can hold still and then jump by several."
      />
      <Progress
        aria-label="Confirmed files"
        value={percent}
        size="page"
        className="my-2.25 block h-auto bg-transparent"
      />
      <p className="text-xs leading-body text-ink-faint">
        {counts.confirmed} of {plural(importCount, 'file', 'files')} confirmed.
        {/* Confirmed bytes are a sum of committed file sizes, so they can only
            ever agree with the bar above them. */}
        {bytesTotal > 0 &&
          ` ${formatBytes(bytesConfirmed)} of ${formatBytes(bytesTotal)}.`}
        {/* The engine reports a rate of zero until it measures one; printing
            "0 B/s" would be a claim that nothing is moving. */}
        {rate > 0 && ` ${formatBytes(rate)}/s.`}
      </p>
      {phase === RunPhase.Previews ||
      (previews.total > 0 && counts.pending === 0) ? (
        <PreviewMeasure previews={previews} />
      ) : null}
    </>
  )
}

/** Previews are measured apart, because a preview is a second, later write. */
function PreviewMeasure({ previews }: { previews: PreviewCounts }) {
  if (previews.total === 0) return null
  return (
    <>
      <Measure
        name="Image previews confirmed"
        value={`${previews.confirmed} of ${previews.total}`}
        question="What an image preview is"
        explanation="A preview is a smaller copy of an image, saved after the image itself. Sia confirms previews on their own, so they can still be finishing once all your files are done."
      />
      <Progress
        aria-label="Image previews confirmed"
        value={Math.round((previews.confirmed / previews.total) * 100)}
        size="page"
        className="my-2.25 block h-auto bg-transparent"
      />
      <p className="text-xs leading-body text-ink-faint">
        {previews.confirmed} of {previews.total} image previews confirmed.
        {previews.waiting > 0 && ` ${previews.waiting} waiting.`}
        {previews.needsChecking > 0 &&
          ` ${previews.needsChecking} needs checking.`}
        {previews.unavailable > 0 && ` ${previews.unavailable} unavailable.`}
      </p>
    </>
  )
}
