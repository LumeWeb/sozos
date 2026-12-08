import { afterEach, expect, it, vi } from 'vitest'
import { RunNotices } from '@/components/steps/transfer/RunNotices'
import { RunPhase } from '@/components/steps/transfer/run-figures'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

/**
 * A commit that failed with files inside it is one event: nobody can say which of
 * them arrived, so the block is named once. Nothing on this screen offers to retry
 * or delete while a result is unknown, because a second attempt over an uncertain
 * copy is how two copies of one file come to exist.
 */

afterEach(() => {
  vi.clearAllMocks()
})

it('names a failed commit once, as the block it was, and offers no blind retry', async () => {
  await render(
    <RunNotices
      phase={RunPhase.Checking}
      importCount={3}
      migrationError={null}
      unknown={3}
      blockFailure={{ count: 3, itemIds: ['a', 'b', 'c'] }}
      onStartAnother={vi.fn()}
    />
  )

  await expect
    .element(page.getByText('3 files sent as one block'))
    .toBeVisible()
  await expect
    .element(page.getByText(/none of them can be confirmed on its own/))
    .toBeVisible()
  // One block, one sentence: the per-file warning is not repeated beside it.
  await expect
    .element(page.getByText(/May have arrived/))
    .not.toBeInTheDocument()
  await expect
    .element(page.getByText(/Sozos won’t retry or delete it/))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: /Retry|Try again/i }))
    .not.toBeInTheDocument()
})

it('offers the next import from a run that ended badly, not only a good one', async () => {
  // A person whose copies are unconfirmed or still waiting is the one the notice
  // tells to check Sia before another attempt: the press it names is this one.
  await render(
    <RunNotices
      phase={RunPhase.Checking}
      importCount={2}
      migrationError={null}
      unknown={2}
      blockFailure={undefined}
      onStartAnother={vi.fn()}
    />
  )
  await expect
    .element(page.getByRole('button', { name: 'Start another import' }))
    .toBeVisible()
})

it('offers the next import after a run stopped with files still waiting', async () => {
  await render(
    <RunNotices
      phase={RunPhase.Interrupted}
      importCount={2}
      migrationError={null}
      unknown={0}
      blockFailure={undefined}
      onStartAnother={vi.fn()}
    />
  )
  await expect
    .element(page.getByRole('button', { name: 'Start another import' }))
    .toBeVisible()
})

it('keeps the next import off a run that is only paused', async () => {
  await render(
    <RunNotices
      phase={RunPhase.Paused}
      importCount={2}
      migrationError={null}
      unknown={0}
      blockFailure={undefined}
      onStartAnother={vi.fn()}
    />
  )

  await expect
    .element(page.getByRole('button', { name: 'Start another import' }))
    .not.toBeInTheDocument()
})

/**
 * The report is the run's own, so it is offered where the run ends and nowhere
 * else, and only a tab that was measuring has one to hand over.
 */
it('offers the run’s report beside the next import', async () => {
  const onDownloadReport = vi.fn()
  await render(
    <RunNotices
      phase={RunPhase.Complete}
      importCount={1}
      migrationError={null}
      unknown={0}
      blockFailure={undefined}
      onStartAnother={vi.fn()}
      onDownloadReport={onDownloadReport}
    />
  )

  await page
    .getByRole('button', { name: 'Download performance report' })
    .click()
  expect(onDownloadReport).toHaveBeenCalledTimes(1)
})

it('offers no report from a tab that was not measuring', async () => {
  await render(
    <RunNotices
      phase={RunPhase.Complete}
      importCount={1}
      migrationError={null}
      unknown={0}
      blockFailure={undefined}
      onStartAnother={vi.fn()}
    />
  )
  await expect
    .element(page.getByRole('button', { name: 'Download performance report' }))
    .not.toBeInTheDocument()
})
