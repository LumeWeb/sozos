import { expect, it } from 'vitest'
import {
  REVIEW_MODE_COPY,
  ReviewMode,
  reviewMode,
  startBlocked,
  startConfirmBody
} from '@/components/steps/review/review-mode'

/**
 * The three reviews, and the two questions each one answers. A mode that had no
 * entry in the table would be a screen with no heading, so the table is read
 * here rather than trusted.
 */

it('names the review the context is in', () => {
  expect(reviewMode({ isResuming: false, isPreviewResuming: false })).toBe(
    ReviewMode.Fresh
  )
  expect(reviewMode({ isResuming: true, isPreviewResuming: false })).toBe(
    ReviewMode.Resume
  )
  expect(reviewMode({ isResuming: true, isPreviewResuming: true })).toBe(
    ReviewMode.Previews
  )
})

it('has a heading and a start for every mode', () => {
  for (const mode of [
    ReviewMode.Fresh,
    ReviewMode.Resume,
    ReviewMode.Previews
  ]) {
    const copy = REVIEW_MODE_COPY[mode]
    expect(copy.title).not.toBe('')
    expect(copy.start).not.toBe('')
    expect(copy.confirmTitle).not.toBe('')
  }
})

it('promises the copy itself, in the app it lands in', () => {
  expect(
    startConfirmBody(ReviewMode.Fresh, { pending: 2, destination: 'sozos' })
  ).toEqual([
    '2 files will be copied into sozos.',
    'Your originals remain in the old drive. Keep this tab open.'
  ])
})

it('says a saved import has pending files, agreeing in number', () => {
  expect(
    startConfirmBody(ReviewMode.Resume, { pending: 1, destination: 'sozos' })[0]
  ).toBe('1 pending file will be copied into sozos.')
  expect(
    startConfirmBody(ReviewMode.Resume, { pending: 3, destination: 'sozos' })[0]
  ).toBe('3 pending files will be copied into sozos.')
})

it('promises previews and no original when resuming previews', () => {
  const body = startConfirmBody(ReviewMode.Previews, {
    pending: 0,
    destination: 'sozos'
  })
  expect(body).toEqual([
    'Only eligible image previews will be created. Already confirmed originals and uncertain previews will not be copied again.'
  ])
})

it('refuses the start for every reason, and previews for one fewer', () => {
  expect(
    startBlocked(ReviewMode.Fresh, { ready: false, running: false, pending: 2 })
  ).toBe(true)
  expect(
    startBlocked(ReviewMode.Fresh, { ready: true, running: true, pending: 2 })
  ).toBe(true)
  expect(
    startBlocked(ReviewMode.Fresh, { ready: true, running: false, pending: 0 })
  ).toBe(true)
  expect(
    startBlocked(ReviewMode.Previews, {
      ready: true,
      running: false,
      pending: 0
    })
  ).toBe(false)
  expect(
    startBlocked(ReviewMode.Resume, { ready: true, running: false, pending: 1 })
  ).toBe(false)
})
