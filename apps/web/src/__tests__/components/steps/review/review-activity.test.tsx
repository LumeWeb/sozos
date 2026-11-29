import { describe, expect, it } from 'vitest'
import { ReviewActivity } from '@/components/steps/review/ReviewActivity'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

/**
 * A press with a duration says what it is doing.
 *
 * Both of the slow presses in a review are round trips: saving a choice
 * re-reads the destination, starting verifies both accounts. A disabled
 * button with no sentence is the shape of an app that has frozen. The line is
 * `role="status"` so it is announced, and it sits outside the scrolling body so a
 * long review cannot scroll the reason out of sight.
 */

describe('the review activity line', async () => {
  it('says what is being saved, and how much of it', async () => {
    await render(
      <ReviewActivity
        activity={{
          title: 'Saving replacement choices',
          detail:
            'Saving 40 replacement choices in this browser. Nothing is copied yet.'
        }}
      />
    )
    const status = page.getByRole('status').element()
    expect(status.textContent).toContain('Saving replacement choices.')
    expect(status.textContent).toContain(
      'Saving 40 replacement choices in this browser. Nothing is copied yet.'
    )
  })

  it('is absent when nothing is happening, rather than saying so', async () => {
    // An idle review has nothing to announce; a permanent "waiting" line is a
    // claim that something is in flight when nothing is.
    await render(<ReviewActivity activity={null} />)
    await expect.element(page.getByRole('status')).not.toBeInTheDocument()
  })
})
