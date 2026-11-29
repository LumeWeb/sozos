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
