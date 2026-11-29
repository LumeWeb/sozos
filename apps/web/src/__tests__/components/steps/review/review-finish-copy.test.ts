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

it('names the files nobody could confirm, singular and plural', () => {
  const one = finishCopy({ completed: 0, skipped: 0, blocked: 1 })
  expect(one.title).toBe('Finish with files nobody could confirm?')
  expect(one.body[0]).toBe(
    '1 file could not be confirmed, so it was not copied. Check it in your Sia app before another attempt.'
  )
  const three = finishCopy({ completed: 0, skipped: 0, blocked: 3 })
  expect(three.body[0]).toBe(
    '3 files could not be confirmed, so they were not copied. Check them in your Sia app before another attempt.'
  )
})
