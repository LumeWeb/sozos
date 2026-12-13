import { Decision } from '@sozos/contracts'
import type { ReviewChoices } from './choices'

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

/** What the replace question is about: every undecided path, or one folder's. */
export type ReplaceAsk = { paths: readonly string[] } | 'all'

/** What a confirmed replace press answers. */
export type ReplacePress = { all: true } | { paths: readonly string[] }

/**
 * What a confirmed replace press answers, given what the question was about.
 *
 * A confirm can arrive after the state naming its subject has cleared, which is what
 * the dialog's exit transition delivers; `null` is answered as nothing rather than as
 * everything, because one of those two replaces every unresolved path in the import.
 */
export function replacePress(ask: ReplaceAsk | null): ReplacePress | null {
  if (ask === null) return null
  return ask === 'all' ? { all: true } : { paths: ask.paths }
}

/** One button above the rows: the decision it saves, and how it reads. */
export interface BulkAction {
  decision: Decision
  /** For a `None` press: which saved answer it takes back. */
  undoes?: 'skips' | 'replacements'
  label: string
  variant: 'soft' | 'plain'
  /** The press asks before it applies. */
  confirms: boolean
}

/**
 * What a bulk button is keyed by.
 *
 * Both undos carry `Decision.None` and differ only in the list they clear, so the
 * decision alone would give two buttons one identity: React would keep one of them
 * across a re-render and bind the other's label to it.
 */
export function bulkActionKey(action: BulkAction): string {
  return action.undoes ?? action.decision
}

/**
 * The bulk answers worth offering, given how many paths are still undecided.
 *
 * "All" needs a plural to be true: one undecided file is already one press away
 * in its own row, so the bulk button appears from two.
 */
export function bulkActions(readings: {
  unresolved: number
  skipped: number
  replaced: number
  canReplace: boolean
}): BulkAction[] {
  const { unresolved, skipped, replaced, canReplace } = readings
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
  // A skip is a saved answer like a replacement, so the way back out is too: a
  // bulk press that lands on the whole list must be able to leave it.
  if (skipped > 1) {
    actions.push({
      decision: Decision.None,
      undoes: 'skips',
      label: 'Undo all skips',
      variant: 'plain',
      confirms: false
    })
  }
  if (replaced > 1) {
    actions.push({
      decision: Decision.None,
      undoes: 'replacements',
      label: 'Undo all replacements',
      variant: 'plain',
      confirms: false
    })
  }
  return actions
}
