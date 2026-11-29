import { expect, it } from 'vitest'
import { finishCopy } from '@/components/steps/review/review-finish-copy'

/**
 * The four reviews that can end this way, stated against the sentence each one
 * produces. A branch nobody can reach is the failure this pins: the copy is
 * decided here, so a case with no branch has no test.
 */

it('says nothing was copied when every file was skipped', () => {
  const copy = finishCopy({ completed: 0, skipped: 2, blocked: 0 })
  expect(copy.title).toBe('Finish without copying files?')
  expect(copy.body[0]).toBe(
    'You skipped 2 files, so nothing will be copied. Your skip choices stay saved in this browser.'
  )
})

it('keeps a skipped file singular', () => {
  expect(
    finishCopy({ completed: 0, skipped: 1, blocked: 0 }).body[0]
  ).toContain('You skipped 1 file, so')
})

it('counts what landed and what was skipped', () => {
  const copy = finishCopy({ completed: 2, skipped: 3, blocked: 0 })
  expect(copy.title).toBe('Mark this import finished?')
  expect(copy.body[0]).toBe(
    '2 files completed and 3 skipped. Nothing remains to copy. Your file history stays saved in this browser.'
  )
})

it('leaves the skip clause out when nothing was skipped', () => {
  const copy = finishCopy({ completed: 1, skipped: 0, blocked: 0 })
  expect(copy.body[0]).toBe(
    '1 file completed. Nothing remains to copy. Your file history stays saved in this browser.'
  )
})

it('says what finishing costs in both situations', () => {
  const keeping =
    'Finishing hides the reminder to resume this import. No files will be uploaded or deleted.'
  expect(finishCopy({ completed: 0, skipped: 1, blocked: 0 }).body[1]).toBe(
    keeping
  )
  expect(finishCopy({ completed: 1, skipped: 0, blocked: 0 }).body[1]).toBe(
    keeping
  )
})

it('says only what is known about a file nobody could confirm', () => {
  // An unconfirmed write may have landed, so the sentence cannot say it was not
  // copied: the person would retry and leave two copies.
  expect(finishCopy({ completed: 0, skipped: 0, blocked: 1 })).toEqual({
    title: 'Finish without the file nobody could confirm?',
    body: [
      '1 file could not be confirmed as copied. Check it in your Sia app before another attempt.',
      'Finishing hides the reminder to resume this import. No files will be uploaded or deleted.'
    ]
  })
})

it('states the whole paragraph for two and three unconfirmed files', () => {
  const keeping =
    'Finishing hides the reminder to resume this import. No files will be uploaded or deleted.'
  expect(finishCopy({ completed: 0, skipped: 0, blocked: 2 })).toEqual({
    title: 'Finish without the 2 files nobody could confirm?',
    body: [
      '2 files could not be confirmed as copied. Check them in your Sia app before another attempt.',
      keeping
    ]
  })
  expect(finishCopy({ completed: 0, skipped: 0, blocked: 3 })).toEqual({
    title: 'Finish without the 3 files nobody could confirm?',
    body: [
      '3 files could not be confirmed as copied. Check them in your Sia app before another attempt.',
      keeping
    ]
  })
})

it('never tells a blocked review it skipped nothing, and counts what landed', () => {
  const skippedNone = finishCopy({ completed: 0, skipped: 0, blocked: 1 })
  expect(skippedNone.body.join(' ')).not.toContain('skipped 0')
  expect(skippedNone.body.join(' ')).not.toContain('You skipped')

  // Files that landed are still news: the failure is not the whole import.
  expect(finishCopy({ completed: 4, skipped: 2, blocked: 1 }).body).toEqual([
    '1 file could not be confirmed as copied. Check it in your Sia app before another attempt.',
    '4 files completed and 2 skipped. Nothing remains to copy. Your file history stays saved in this browser.',
    'Finishing hides the reminder to resume this import. No files will be uploaded or deleted.'
  ])
  expect(finishCopy({ completed: 0, skipped: 2, blocked: 1 }).body[1]).toBe(
    'Your skip choices for 2 files stay saved in this browser.'
  )
})
