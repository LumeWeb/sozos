import { expect, it } from 'vitest'
import {
  bulkActionKey,
  bulkActions,
  conflictBadges
} from '@/components/steps/review/decisions'
import { Decision } from '@sozos/contracts'
import type { ReviewChoices } from '@/components/steps/review/review-choices'

/**
 * The conflict list's badges and bulk buttons, read off a table.
 *
 * These are the two places the screen repeats a decision made in a row, so they
 * are also the two places a stale count could offer an action that does nothing.
 */

/** Only the three lists a badge is read from, which is all the badges ask for. */
type ChoiceLists = Pick<ReviewChoices, 'skipped' | 'replaced' | 'versioned'>

const choices = (over: Partial<ChoiceLists> = {}): ChoiceLists => ({
  skipped: [],
  replaced: [],
  versioned: [],
  ...over
})

it('gives a path one badge per standing choice', () => {
  expect(conflictBadges('/a', choices({ skipped: ['/a'] }))).toEqual([
    'Skipped (no write)'
  ])
  expect(conflictBadges('/a', choices({ replaced: ['/a'] }))).toEqual([
    'Replace file'
  ])
  expect(conflictBadges('/a', choices({ versioned: ['/a'] }))).toEqual([
    'Add another version'
  ])
  expect(conflictBadges('/b', choices({ skipped: ['/a'] }))).toEqual([])
})

it('offers the bulk answers only once there is more than one of them', () => {
  expect(
    bulkActions({ unresolved: 1, skipped: 0, replaced: 0, canReplace: true })
  ).toEqual([])
  expect(
    bulkActions({ unresolved: 0, skipped: 0, replaced: 1, canReplace: true })
  ).toEqual([])
  expect(
    bulkActions({
      unresolved: 2,
      skipped: 0,
      replaced: 0,
      canReplace: true
    }).map((action) => action.label)
  ).toEqual(['Skip all 2 conflicts', 'Replace all (2)'])
  expect(
    bulkActions({
      unresolved: 2,
      skipped: 0,
      replaced: 3,
      canReplace: true
    }).map((action) => action.decision)
  ).toEqual([Decision.Skip, Decision.Replace, Decision.None])
})

it('offers the way back out of a bulk skip, which is the same press in reverse', () => {
  // A bulk skip lands on the whole list, so the way out of it has to be bulk too.
  const undoSkipping = bulkActions({
    unresolved: 0,
    skipped: 3,
    replaced: 0,
    canReplace: true
  })
  expect(undoSkipping.map((action) => [action.label, action.undoes])).toEqual([
    ['Undo all skips', 'skips']
  ])
  const both = bulkActions({
    unresolved: 0,
    skipped: 3,
    replaced: 2,
    canReplace: true
  })
  expect(both.map((action) => action.undoes)).toEqual(['skips', 'replacements'])
  // Two buttons, one decision value: the identity a row is keyed by has to differ.
  expect(both.map(bulkActionKey)).toEqual(['skips', 'replacements'])
})

it('leaves out a replacement the destination cannot make', () => {
  expect(
    bulkActions({
      unresolved: 2,
      skipped: 0,
      replaced: 0,
      canReplace: false
    }).map((action) => action.decision)
  ).toEqual([Decision.Skip])
})

it('asks before applying a bulk replacement, and only before that one', () => {
  const actions = bulkActions({
    unresolved: 2,
    skipped: 0,
    replaced: 2,
    canReplace: true
  })
  expect(actions.map((action) => [action.decision, action.confirms])).toEqual([
    [Decision.Skip, false],
    [Decision.Replace, true],
    [Decision.None, false]
  ])
})
