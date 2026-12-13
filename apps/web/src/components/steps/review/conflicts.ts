/**
 * The conflicts read as folders rather than as paths.
 *
 * A destination that already holds most of an import produces as many conflict rows
 * as the import has files, and a list of thousands says nothing a person can act on.
 * The folder is the thing they chose, so it is the thing they answer for: one line
 * per folder with its count, one answer for the folder, and the paths inside it only
 * when somebody asks to see them.
 */

/** What the review already knows about each path's standing answer. */
export interface ConflictRead {
  skipped: readonly string[]
  replaced: readonly string[]
  versioned: readonly string[]
}

/** What a folder as a whole is set to. */
export enum DirectoryAnswer {
  /** Nothing yet, or more than one answer inside it. */
  None = 'none',
  Skip = 'skip',
  Replace = 'replace',
  Version = 'version'
}

/** One folder's conflicts, with the count behind each answer. */
export interface ConflictGroup {
  /** The folder the paths land in; '/' for the pick's own top level. */
  directory: string
  paths: string[]
  /** The paths in this folder nothing has answered yet, in the same order. */
  unanswered: string[]
  unresolved: number
  skipped: number
  replaced: number
  versioned: number
  /** The answer every path in the folder holds, or none when they differ. */
  answer: DirectoryAnswer
}

/** The folder a reviewed path lands in. */
export function directoryOf(path: string): string {
  const cut = path.lastIndexOf('/')
  return cut <= 0 ? '/' : path.slice(0, cut)
}

const ANSWERS: readonly {
  at: keyof ConflictRead
  answer: DirectoryAnswer
}[] = [
  { at: 'skipped', answer: DirectoryAnswer.Skip },
  { at: 'replaced', answer: DirectoryAnswer.Replace },
  { at: 'versioned', answer: DirectoryAnswer.Version }
]

/**
 * Folds the conflict paths into folders, ordered by how much attention they need.
 *
 * A folder that still holds an undecided path comes first, because those are the
 * only folders that can stop the import; the rest are reported under it in the
 * order a person can scan.
 */
export function conflictGroups(
  paths: readonly string[],
  read: ConflictRead
): ConflictGroup[] {
  const skipped = new Set(read.skipped)
  const replaced = new Set(read.replaced)
  const versioned = new Set(read.versioned)
  const byDirectory = new Map<string, ConflictGroup>()
  for (const path of paths) {
    const directory = directoryOf(path)
    let group = byDirectory.get(directory)
    if (!group) {
      group = {
        directory,
        paths: [],
        unanswered: [],
        unresolved: 0,
        skipped: 0,
        replaced: 0,
        versioned: 0,
        answer: DirectoryAnswer.None
      }
      byDirectory.set(directory, group)
    }
    group.paths.push(path)
    if (skipped.has(path)) group.skipped += 1
    else if (replaced.has(path)) group.replaced += 1
    else if (versioned.has(path)) group.versioned += 1
    else group.unresolved += 1
  }
  const groups = [...byDirectory.values()]
  for (const group of groups) {
    group.paths.sort((left, right) => left.localeCompare(right))
    group.unanswered = group.paths.filter(
      (path) =>
        !skipped.has(path) && !replaced.has(path) && !versioned.has(path)
    )
    const held = ANSWERS.filter((entry) => group[entry.at] > 0)
    // One answer across the whole folder is the answer; a folder holding two is
    // mixed, and a mixed folder asks the person to say which files they mean.
    group.answer =
      held.length === 1 && group.unresolved === 0
        ? held[0]!.answer
        : DirectoryAnswer.None
  }
  return groups.sort(
    (left, right) =>
      Number(right.unresolved > 0) - Number(left.unresolved > 0) ||
      left.directory.localeCompare(right.directory)
  )
}
