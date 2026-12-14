import type { ReviewFacts } from './facts'

/**
 * Every selected file, in exactly one bucket.
 *
 * A review of a thousand files cannot be read row by row, so what replaces reading
 * it is an account that adds up: each selected file is to be copied, replacing
 * something, added as a version, skipped, waiting for an answer, failed, or already
 * done — and never two of those. A count that does not add up is a bug the screen
 * can show rather than promise.
 */
export interface ImportCounts {
  /** Files a run writes at a path the destination does not hold. */
  copy: number
  /** Files a run writes over a copy the person chose to replace. */
  replace: number
  /** Files a run writes beside the copy already there. */
  version: number
  /** Files a person chose to leave alone. */
  skip: number
  /** Files the source would not open, which no run asks for again. */
  unreadable: number
  /** Conflicts nobody has answered yet; a run cannot start over these. */
  unanswered: number
  /** Files nothing can copy without somebody checking them. */
  failed: number
  /** Files already at their destination. */
  completed: number
}

/**
 * The counts as one sentence, highest consequence first.
 *
 * Copying is what the press does; replacing is what it undoes in the app; the rest
 * only appears when it is not zero, because a line of zeroes is read as "fine" at a
 * glance and as nothing at all on the second look.
 */
export function countSentence(counts: ImportCounts): string {
  const parts = [`${counts.copy.toLocaleString()} to copy`]
  if (counts.replace > 0)
    parts.push(`${counts.replace.toLocaleString()} to replace`)
  if (counts.version > 0)
    parts.push(`${counts.version.toLocaleString()} as new versions`)
  if (counts.skip > 0) parts.push(`${counts.skip.toLocaleString()} to skip`)
  if (counts.unreadable > 0)
    parts.push(`${counts.unreadable.toLocaleString()} couldn’t be read`)
  if (counts.unanswered > 0)
    parts.push(`${counts.unanswered.toLocaleString()} need an answer`)
  if (counts.failed > 0) parts.push(`${counts.failed.toLocaleString()} failed`)
  if (counts.completed > 0)
    parts.push(`${counts.completed.toLocaleString()} already there`)
  return parts.join(' · ')
}

/** Everything the counts add up to. */
export function counted(counts: ImportCounts): number {
  return (
    counts.copy +
    counts.replace +
    counts.version +
    counts.skip +
    counts.unreadable +
    counts.unanswered +
    counts.failed +
    counts.completed
  )
}

/**
 * Reads the counts from the plan and what the person has answered.
 *
 * A conflict is counted by its answer, so answering a folder moves its paths out of
 * `unanswered` in the same press that saves them: the number the start button reads
 * is the number the conflict list just changed. A skip is written into the plan as a
 * skipped item, so it is counted from the plan's own skip count rather than from the
 * runnable items, which no longer hold it.
 */
export function importCounts(
  facts: ReviewFacts,
  answers: {
    skipped: readonly string[]
    replaced: readonly string[]
    versioned: readonly string[]
    unresolved: readonly string[]
  }
): ImportCounts {
  const ran = new Set(facts.runnable.map((item) => item.selection.file.path))
  const inside = (paths: readonly string[]) =>
    paths.filter((path) => ran.has(path)).length
  const replace = inside(answers.replaced)
  const version = inside(answers.versioned)
  const unanswered = inside(answers.unresolved)
  return {
    copy: facts.runnable.length - replace - version - unanswered,
    replace,
    version,
    skip: facts.skipped,
    unreadable: facts.unreadable,
    unanswered,
    failed: facts.blocked,
    completed: facts.completed
  }
}
