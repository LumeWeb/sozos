import { expect, it } from 'vitest'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'
import { ReviewNotices } from '@/components/steps/review/ReviewNotices'

/**
 * A file the source would not open is named on the screen and nowhere else.
 *
 * The review is the only place the person learns which file it will leave behind, so
 * the notice lists the paths behind a summary; the log and the saved row carry the
 * count, never a name from somebody's drive.
 */

const inventory = {
  state: 'ready',
  matches: [],
  error: null,
  version: 0,
  refresh: async () => {}
} as unknown as Parameters<typeof ReviewNotices>[0]['inventory']

it('names each file the source would not open', async () => {
  await render(
    <ReviewNotices
      bindingError={null}
      inventory={inventory}
      unreadable={['/Photos/holiday-1.jpg', '/Photos/holiday-2.jpg']}
      onRetry={() => {}}
      onPrepare={() => {}}
    />
  )
  await expect
    .element(
      page.getByText(
        'The source would not open 2 files, so they won’t be copied:'
      )
    )
    .toBeVisible()
  // The list stays behind a summary so a review of thousands does not open with it,
  // and the paths are in the document for the person who asks.
  await page.getByText('Show the files').click()
  await expect.element(page.getByText('/Photos/holiday-1.jpg')).toBeVisible()
  await expect.element(page.getByText('/Photos/holiday-2.jpg')).toBeVisible()
})

it('says nothing about files the source could read', async () => {
  await render(
    <ReviewNotices
      bindingError={null}
      inventory={inventory}
      unreadable={[]}
      onRetry={() => {}}
      onPrepare={() => {}}
    />
  )
  expect(document.querySelector('[data-slot="unreadable-files"]')).toBeNull()
})
