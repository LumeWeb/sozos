import { Decision } from '@sozos/contracts'
import type { ReviewChoices } from './review-choices'

/**
 * What the conflict list offers, as tables.
 *
 * A conflict row shows one badge per standing choice, and the bulk answer above
 * the rows is one button per decision it can save time on. Both are the same
 * fact read twice, what has this path already been told, so both are computed here,
 * where the count that decides whether to show them is written once.
 */

/** The badges a row shows, in the order the choices were made. */
export function conflictBadges(
  path: string,
  choices: Pick<ReviewChoices, 'skipped' | 'replaced' | 'versioned'>
): string[] {
  const badges: string[] = []
  if (choices.skipped.includes(path)) badges.push('Skipped (no write)')
  if (choices.replaced.includes(path)) badges.push('Replace file')
  if (choices.versioned.includes(path)) badges.push('Add another version')
  return badges
}

/** One button above the rows: the decision it saves, and how it reads. */
export interface BulkAction {
  decision: Decision
  label: string
  variant: 'soft' | 'plain'
  /** The press asks before it applies. */
  confirms: boolean
}

/**
 * The bulk answers worth offering, given how many paths are still undecided.
 *
 * "All" needs a plural to be true: one undecided file is already one press away
 * in its own row, so the bulk button appears from two.
 */
export function bulkActions(readings: {
  unresolved: number
  replaced: number
  canReplace: boolean
}): BulkAction[] {
  const { unresolved, replaced, canReplace } = readings
  const actions: BulkAction[] = []
  if (unresolved > 1) {
    actions.push({
      decision: Decision.Skip,
      label: `Skip all ${unresolved} conflicts`,
      variant: 'soft',
      confirms: false
    })
    if (canReplace) {
      actions.push({
        decision: Decision.Replace,
        label: `Replace all (${unresolved})`,
        variant: 'soft',
        confirms: true
      })
    }
  }
  if (replaced > 1) {
    actions.push({
      decision: Decision.None,
      label: 'Undo all replacements',
      variant: 'plain',
      confirms: false
    })
  }
  return actions
}
