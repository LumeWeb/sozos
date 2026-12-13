/**
 * The conflict list as a file somebody can sort.
 *
 * A review of thousands is not read in a dialog: it is read in a spreadsheet, or it
 * is not read at all. The export is the same list the screen shows, with the answer
 * each path holds, so the page can be checked against what was decided and the
 * decision has a record after the tab closes.
 */

export const CONFLICT_CSV_HEADER = 'path,answer,folder'

/**
 * A byte-order mark, so a spreadsheet reads the file as UTF-8.
 *
 * Excel decodes a bare CSV with the system codepage, which turns an accented path
 * into something nobody can compare with the list on screen — in the file that exists
 * to make that comparison.
 */
export const CONFLICT_CSV_BOM = '\uFEFF'

/** The folder a reviewed path lands in. */
function directoryOf(path: string): string {
  const cut = path.lastIndexOf('/')
  return cut <= 0 ? '/' : path.slice(0, cut)
}

/** The words a row's answer is written as, in the order a screen would say them. */
export enum ConflictAnswer {
  Skip = 'skip',
  Replace = 'replace',
  Version = 'add a version',
  Unanswered = 'needs an answer'
}

/** One field, quoted only when a reader would otherwise split it. */
function field(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

/** The answer a path holds, as the file spells it. */
function answerOf(
  path: string,
  held: {
    skipped: Set<string>
    replaced: Set<string>
    versioned: Set<string>
  }
): ConflictAnswer {
  const answers: readonly [Set<string>, ConflictAnswer][] = [
    [held.skipped, ConflictAnswer.Skip],
    [held.replaced, ConflictAnswer.Replace],
    [held.versioned, ConflictAnswer.Version]
  ]
  return (
    answers.find(([paths]) => paths.has(path))?.[1] ?? ConflictAnswer.Unanswered
  )
}

/**
 * Writes the conflicts as CSV, one line per path.
 *
 * The folder is a column rather than a section, so sorting by either column works in
 * whatever the person opens it with, and a path that holds a comma, a quote or a
 * newline stays one value.
 */
export function conflictCsv(
  paths: readonly string[],
  answers: {
    skipped: readonly string[]
    replaced: readonly string[]
    versioned: readonly string[]
    unresolved: readonly string[]
    /** Replacements the destination no longer shows, which no run will carry out. */
    stale?: readonly string[]
  }
): string {
  const skipped = new Set(answers.skipped)
  const replaced = new Set(answers.replaced)
  const versioned = new Set(answers.versioned)
  const stale = new Set(answers.stale ?? [])
  const lines = [...paths]
    .map((path) => ({ path, folder: directoryOf(path) }))
    .sort(
      (left, right) =>
        left.folder.localeCompare(right.folder) ||
        left.path.localeCompare(right.path)
    )
    .map(({ path, folder }) => {
      return [
        field(path),
        // A stale replacement is one the import refuses to carry out, so the file says
        // the answer it needs rather than the answer it holds.
        stale.has(path)
          ? ConflictAnswer.Unanswered
          : answerOf(path, { skipped, replaced, versioned }),
        field(folder)
      ].join(',')
    })
  return `${CONFLICT_CSV_BOM}${[CONFLICT_CSV_HEADER, ...lines].join('\n')}\n`
}
