import { expect, it } from 'vitest'
import { ItemState } from '../plan'

/**
 * These strings are written into every saved record on disk. Renaming one is a
 * data-format change that silently invalidates every saved import, so the values
 * are asserted.
 */
it('keeps the persisted item states as they were written', () => {
  expect(Object.values(ItemState)).toEqual([
    'pending',
    'in_progress',
    'completed',
    'failed',
    'skipped'
  ])
  expect(ItemState.InProgress).toBe('in_progress')
})
