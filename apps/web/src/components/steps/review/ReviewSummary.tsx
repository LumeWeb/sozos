import type { ByteTransferPlan, FileResource } from '@sozos/contracts'
import { isRunnableItem } from '@sozos/transfer'
import { forecastBlocks } from '@/lib/block-forecast'
import { binLayout } from '@/lib/bins'
import { formatBytes } from '@/lib/utils'
import { plural } from '@/lib/many'

/**
 * What the review is about to do, in numbers.
 *
 * A block costs its capacity whether it holds one file or two hundred, so the
 * forecast that matters is how much of the pinned space goes unused, ahead of total
 * size. The plan is cut into commits, so "how many bins" is how many things can fail
 * independently: a number that has to come from the same grouping the executor will
 * run, so it is read from `lib/bins`.
 *
 * A saved import reports what is left, not what already landed: the files a
 * rerun will actually copy are the runnable items, and a summary that included
 * completed ones would promise work nobody is going to do.
 */
export function ReviewSummary({
  plan,
  files,
  sourceName,
  destinationName,
  groupedReplacements
}: {
  plan: ByteTransferPlan | null
  /** The files being reviewed, used before a plan exists. */
  files: readonly FileResource[]
  sourceName: string
  destinationName: string
  /** Whether this destination commits a reviewed replacement with its own upload. */
  groupedReplacements: boolean
}) {
  const remaining = plan
    ? plan.items.filter(isRunnableItem).map((item) => item.selection.file)
    : files
  const totalSize = remaining.reduce((sum, file) => sum + file.size, 0)
  const rows: [string, string][] = [
    ['From', sourceName],
    ['To app', destinationName],
    ['Files', String(remaining.length)],
    ['Total size', formatBytes(totalSize)]
  ]
  // A bin is one upload and one finalize, so a run of one file still commits
  // once; a plan of nothing has nothing to commit.
  const commits = plan
    ? binLayout(plan.items.filter(isRunnableItem), groupedReplacements).length
    : 0
  if (commits > 0) rows.push(['Commits', String(commits)])
  const forecast = remaining.length
    ? forecastBlocks(
        remaining.map((file) => ({
          id: file.id,
          path: file.path,
          size: file.size
        }))
      )
    : null

  return (
    <section data-slot="review-summary" aria-label="Import summary">
      <dl className="my-5.5 border-t border-line-soft text-sm">
        {rows.map(([label, value]) => (
          <div
            key={label}
            className="flex justify-between gap-3 border-b border-line-soft px-0 py-3.5 text-body"
          >
            <dt className="text-ink-faint">{label}</dt>
            <dd className="m-0 text-right font-bold">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-4.5 mb-0 text-sm leading-5">
        <p className="mb-1.5 text-xs leading-body text-ink-faint">
          Sia stores files in blocks of up to 40 MiB, and a block costs the same
          whether it holds one file or two hundred. A 10 KB file still uses a
          whole block, which is why files this size travel together in one.
        </p>
        {forecast && (
          <p
            data-slot="block-forecast"
            className="mb-1.5 text-xs leading-body text-ink-faint"
          >
            This import uses about {plural(forecast.slabs, 'block', 'blocks')} (
            {formatBytes(forecast.pinnedBytes)} pinned), and{' '}
            {forecast.paddingPercent === 0
              ? 'none of that space is wasted'
              : `${forecast.paddingPercent}% of it is unused space`}
            .
          </p>
        )}
      </div>
    </section>
  )
}
