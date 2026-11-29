import { expect, it } from 'vitest'
import { RunSummary } from '@/components/steps/transfer/RunSummary'
import {
  countPreviews,
  RunPhase,
  type RunCounts
} from '@/components/steps/transfer/run-figures'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

/**
 * The one number the screen is allowed to call progress: copies the destination
 * confirmed. A byte count sits beside it because bytes say how much moved, and a
 * rate appears only when the engine measured one: "0 B/s" while files are
 * streaming would be a claim that nothing is happening.
 */

const counts: RunCounts = {
  confirmed: 1,
  importing: 1,
  unknown: 0,
  pending: 0,
  stillCopying: 1,
  notCommitted: 0
}

it('counts confirmed copies only, and prints no rate it did not measure', async () => {
  await render(
    <RunSummary
      phase={RunPhase.Running}
      counts={counts}
      importCount={2}
      skipped={1}
      percent={50}
      bytesConfirmed={4_194_304}
      bytesTotal={8_388_608}
      rate={0}
      previews={countPreviews([])}
    />
  )

  await expect.element(page.getByText('Importing your files…')).toBeVisible()
  const bar = page
    .getByRole('progressbar', { name: 'Confirmed files' })
    .element()
  expect(bar.getAttribute('aria-valuenow')).toBe('50')
  await expect
    .element(
      page
        .getByRole('list', { name: 'File status counts' })
        .getByText('1 importing')
    )
    .toBeVisible()
  // The skipped file is named, and stays out of the import's work count.
  await expect.element(page.getByText('1 skipped')).toBeVisible()
  await expect
    .element(page.getByText('1 of 2 files confirmed. 4 MB of 8 MB.'))
    .toBeVisible()
  await expect.element(page.getByText(/\/s\./)).not.toBeInTheDocument()
})
