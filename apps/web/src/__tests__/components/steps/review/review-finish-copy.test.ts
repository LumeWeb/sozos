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

const keeping =
  'Finishing hides the reminder to resume this import. No files will be uploaded or deleted.'

it('gives a file that needs checking the screen’s own account of it', () => {
  // A write nobody could confirm may have landed, so the sentence never says it was
  // not copied; a write the destination refused is known not to have landed, so a
  // sentence claiming nobody could confirm it would be wrong the other way.
  expect(finishCopy({ completed: 0, skipped: 0, blocked: 1 })).toEqual({
    title: 'Finish without the file that needs checking?',
    body: [
      '1 file needs checking, and Sozos won’t copy it again on its own. Check it in your Sia app before trying again.',
      keeping
    ]
  })
})

it('states the whole paragraph for two and three files that need checking', () => {
  expect(finishCopy({ completed: 0, skipped: 0, blocked: 2 })).toEqual({
    title: 'Finish without the 2 files that need checking?',
    body: [
      '2 files need checking, and Sozos won’t copy them again on its own. Check them in your Sia app before trying again.',
      keeping
    ]
  })
  expect(finishCopy({ completed: 0, skipped: 0, blocked: 3 })).toEqual({
    title: 'Finish without the 3 files that need checking?',
    body: [
      '3 files need checking, and Sozos won’t copy them again on its own. Check them in your Sia app before trying again.',
      keeping
    ]
  })
})

it('counts what landed without claiming the import is complete', () => {
  const skippedNone = finishCopy({ completed: 0, skipped: 0, blocked: 1 })
  expect(skippedNone.body.join(' ')).not.toContain('skipped 0')
  expect(skippedNone.body.join(' ')).not.toContain('You skipped')

  // Files that landed are still news, and the file that needs checking is still
  // outstanding, so this branch cannot say nothing remains.
  const mixed = finishCopy({ completed: 4, skipped: 2, blocked: 1 })
  expect(mixed.body).toEqual([
    '1 file needs checking, and Sozos won’t copy it again on its own. Check it in your Sia app before trying again.',
    '4 files completed and 2 skipped. Your file history stays saved in this browser.',
    keeping
  ])
  expect(mixed.body.join(' ')).not.toContain('Nothing remains')
  expect(finishCopy({ completed: 0, skipped: 2, blocked: 1 }).body[1]).toBe(
    'Your skip choices for 2 files stay saved in this browser.'
  )
  // A finished import does say it, because there it is true.
  expect(
    finishCopy({ completed: 4, skipped: 0, blocked: 0 }).body[0]
  ).toContain('Nothing remains to copy.')
})
