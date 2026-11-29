import { expect, it } from 'vitest'
import { Decision } from '@sozos/contracts'
import { bulkLists } from '@/components/steps/review/review-choices'

/**
 * What one bulk answer saves.
 *
 * Every bulk press states the whole review: the lists it is not about are sent as
 * they stand, and the list it is about is filled — or emptied, because "Undo all
 * replacements" is the bulk press that takes an answer back rather than giving one.
 */

const current = {
  skipped: ['/skipped'],
  versioned: ['/versioned'],
  replaced: ['/a', '/b'],
  unresolved: ['/waiting']
}

it('empties the replacements when the bulk undo is pressed', () => {
  expect(bulkLists(Decision.None, current)).toEqual({
    skips: ['/skipped'],
    versions: ['/versioned'],
    replacements: []
  })
})

it('fills the list a bulk answer is about and leaves the others as they stand', () => {
  expect(bulkLists(Decision.Skip, current)).toEqual({
    skips: ['/skipped', '/waiting'],
    versions: ['/versioned'],
    replacements: ['/a', '/b']
  })
  expect(bulkLists(Decision.Replace, current)).toEqual({
    skips: ['/skipped'],
    versions: ['/versioned'],
    replacements: ['/a', '/b', '/waiting']
  })
})
