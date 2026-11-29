import { expect, it } from 'vitest'
import {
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

const choices = (over: Partial<ReviewChoices> = {}): ReviewChoices =>
  ({
    unresolved: [],
    skipped: [],
    replaced: [],
    versioned: [],
    stale: [],
    capabilities: { replace: true, version: true },
    activity: null,
    busy: false,
    error: null,
    notice: null,
    ...over
  }) as ReviewChoices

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
  expect(bulkActions({ unresolved: 1, replaced: 0, canReplace: true })).toEqual(
    []
  )
  expect(bulkActions({ unresolved: 0, replaced: 1, canReplace: true })).toEqual(
    []
  )
  expect(
    bulkActions({ unresolved: 2, replaced: 0, canReplace: true }).map(
      (action) => action.label
    )
  ).toEqual(['Skip all 2 conflicts', 'Replace all (2)'])
  expect(
    bulkActions({ unresolved: 2, replaced: 3, canReplace: true }).map(
      (action) => action.decision
    )
  ).toEqual([Decision.Skip, Decision.Replace, Decision.None])
})

it('leaves out a replacement the destination cannot make', () => {
  expect(
    bulkActions({ unresolved: 2, replaced: 0, canReplace: false }).map(
      (action) => action.decision
    )
  ).toEqual([Decision.Skip])
})

it('asks before applying a bulk replacement, and only before that one', () => {
  const actions = bulkActions({ unresolved: 2, replaced: 2, canReplace: true })
  expect(actions.map((action) => [action.decision, action.confirms])).toEqual([
    [Decision.Skip, false],
    [Decision.Replace, true],
    [Decision.None, false]
  ])
})
