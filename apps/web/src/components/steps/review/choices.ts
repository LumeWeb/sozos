import { useCallback, useMemo, useState } from 'react'
import {
  Decision,
  isCollisionSkip,
  messageOf,
  type ByteTransferPlan,
  type FileWriter,
  type ObservedDestinationFile
} from '@sozos/contracts'
import type { TransferCoordinator } from '@sozos/transfer'

/**
 * What to do about a file the destination already holds.
 *
 * Three answers, and only three: leave it alone, replace it, or keep it and add
 * the new copy as another version. None of them writes anything: a choice is
 * saved intent, and the import still has to be confirmed. Every press here
 * therefore returns a fresh plan and touches no file, and the buttons stay
 * disabled while a previous choice is still being saved: two choices saved out
 * of order would describe a review nobody made.
 *
 * The choice is held on the plan item, which a resumed import reads, so this hook
 * may be discarded on any render. An item with a prior outcome is not offered a
 * button that would rewrite it.
 */

/**
 * What a save is doing, in one sentence a person can read while they wait.
 *
 * Saving a choice is a round trip to the destination (a replacement re-reads
 * what is there before it can name it), so the press has a duration and the
 * screen has to say what it is. A disabled button with no sentence is what a
 * person reads as a frozen app.
 */
/** The noun a decision's sentence uses; `None` is a press that clears them. */
const DECISION_WORD: Record<Decision, string> = {
  [Decision.None]: 'clearing',
  [Decision.Skip]: 'skip',
  [Decision.Replace]: 'replacement',
  [Decision.Version]: 'version'
}

/** Whether the last press worked, and what it said. */
export enum ChoiceTone {
  Ok = 'ok',
  Error = 'error'
}

export interface ChoiceResult {
  tone: ChoiceTone
  message: string
}

export interface ChoiceActivity {
  title: string
  detail: string
}

export interface ReviewChoices {
  /** Paths the destination holds and nobody has decided about yet. */
  unresolved: string[]
  skipped: string[]
  replaced: string[]
  versioned: string[]
  /** A saved replacement no longer matches what the destination shows. */
  stale: string[]
  capabilities: { replace: boolean; version: boolean }
  /** What the last press is doing, or null when nothing is being saved. */
  activity: ChoiceActivity | null
  /** `activity !== null`, named for the buttons that only need the yes or no. */
  busy: boolean
  /** What the last press's round trip answered: what it saved, or why it failed. */
  result: ChoiceResult | null
  decisionFor(path: string): Decision
  choose(path: string, decision: Decision): Promise<void>
  /** The same answer for one folder's worth of paths. */
  choosePaths(paths: readonly string[], decision: Decision): Promise<void>
  /** The same answer for every undecided path. */
  chooseAll(
    decision: Decision,
    undoes?: 'skips' | 'replacements' | undefined
  ): Promise<void>
}

/**
 * The three lists one bulk answer saves.
 *
 * A bulk answer states the whole review, so it is the current lists with the one
 * it is about filled — or, for `None`, emptied: "Undo all replacements" is the
 * bulk way back out of a saved answer, and every other bulk press is the bulk way
 * in.
 */
export function bulkLists(
  decision: Decision,
  current: {
    undoes?: 'skips' | 'replacements' | undefined
    skipped: string[]
    versioned: string[]
    replaced: string[]
    unresolved: string[]
  }
): { skips: string[]; versions: string[]; replacements: string[] } {
  const undoesSkips = decision === Decision.None && current.undoes === 'skips'
  let skips = current.skipped
  if (decision === Decision.Skip)
    skips = [...new Set([...current.skipped, ...current.unresolved])]
  else if (undoesSkips) skips = []
  const versions = current.versioned
  let replacements = current.replaced
  if (decision === Decision.Replace)
    replacements = [...new Set([...current.replaced, ...current.unresolved])]
  else if (decision === Decision.None && !undoesSkips) replacements = []
  return { skips, versions, replacements }
}

/** One sentence for one answer, used by the single row and by the bulk press. */
function activityFor(decision: Decision, count: number): ChoiceActivity {
  const what = DECISION_WORD[decision]
  const choices = count === 1 ? 'choice' : 'choices'
  if (decision === Decision.None || count === 0)
    return {
      title: `Clearing your choice`,
      detail: 'Updating the saved review choices in this browser.'
    }
  return {
    title: `Saving ${what} ${choices}`,
    detail: `Saving ${count} ${what} ${choices} in this browser. Nothing is copied yet.`
  }
}

/** What the screen says after a bulk answer, in the tense of what it did. */
/** One sentence for one answer, whether it was saved for one path or for a folder. */
function choiceSentence(decision: Decision): string {
  if (decision === Decision.None) return 'Choice cleared.'
  if (decision === Decision.Skip) return 'Skip choice saved.'
  if (decision === Decision.Replace) return 'Replacement choice saved.'
  return 'Version choice saved.'
}

function bulkSentence(
  decision: Decision,
  undoes?: 'skips' | 'replacements'
): string {
  if (decision === Decision.Skip) return 'Skip choices saved.'
  if (decision === Decision.Replace) return 'Replacement choices saved.'
  if (undoes === 'skips') return 'Skip choices cleared.'
  return 'Replacement choices cleared.'
}

/** The three lists a review holds, as the coordinator takes them. */
interface ChoiceLists {
  skips: string[]
  versions: string[]
  replacements: string[]
}

/**
 * The three lists after one file's answer.
 *
 * A file holds one answer, so every list loses the path first and the list the
 * decision names gets it back. A switch between two answers therefore moves the
 * path instead of copying it, and `None` leaves it in none of them.
 */
export function chosenLists(
  decision: Decision,
  path: string,
  current: { skipped: string[]; versioned: string[]; replaced: string[] }
): ChoiceLists {
  const without = (list: string[]) => list.filter((entry) => entry !== path)
  const withDecision = (list: string[], match: Decision) =>
    decision === match ? [...without(list), path] : without(list)
  return {
    skips: withDecision(current.skipped, Decision.Skip),
    versions: withDecision(current.versioned, Decision.Version),
    replacements: withDecision(current.replaced, Decision.Replace)
  }
}

/**
 * The three lists after one answer for a folder's worth of paths.
 *
 * One file at a time would rebuild every list for every path, which is quadratic in
 * a folder that holds a thousand. Each path is still taken out of every list first,
 * so a path can only ever hold one answer; the union is built once.
 */
export function chosenListsFor(
  decision: Decision,
  paths: readonly string[],
  current: { skipped: string[]; versioned: string[]; replaced: string[] }
): ChoiceLists {
  if (paths.length === 0)
    return {
      skips: current.skipped,
      versions: current.versioned,
      replacements: current.replaced
    }
  const changing = new Set(paths)
  const keep = (list: string[]) => list.filter((entry) => !changing.has(entry))
  const add = (list: string[]) => [...list, ...paths]
  const lists = {
    skips: keep(current.skipped),
    versions: keep(current.versioned),
    replacements: keep(current.replaced)
  }
  if (decision === Decision.Skip) lists.skips = add(lists.skips)
  else if (decision === Decision.Replace)
    lists.replacements = add(lists.replacements)
  else if (decision === Decision.Version) lists.versions = add(lists.versions)
  return lists
}

export function useReviewChoices({
  plan,
  coordinator,
  writer,
  observed,
  onPlan
}: {
  plan: ByteTransferPlan | null
  coordinator: TransferCoordinator | null
  writer: FileWriter | null
  /** What the destination reported holding, from the latest check. */
  observed: readonly ObservedDestinationFile[]
  onPlan: (plan: ByteTransferPlan) => void
}): ReviewChoices {
  const [activity, setActivity] = useState<ChoiceActivity | null>(null)
  const busy = activity !== null
  const [result, setResult] = useState<ChoiceResult | null>(null)
  const capabilities = {
    replace: !!writer?.overwrite,
    version: !!writer?.versions
  }
  // One pass over the plan and one over the check: an import holds thousands of
  // files and this hook reads again on every press, so no path may scan the list
  // it came from.
  const { skipped, replaced, versioned, unresolved, stale, idsFor } =
    useMemo(() => {
      const paths: string[] = []
      const skips: string[] = []
      const replacements: string[] = []
      const versions: string[] = []
      for (const item of plan?.items ?? []) {
        const path = item.selection.file.path
        paths.push(path)
        if (isCollisionSkip(item)) skips.push(path)
        const action = item.selection.conflict?.action
        if (action === 'overwrite-current' || action === 'replace-if-current')
          replacements.push(path)
        else if (action === 'add-version') versions.push(path)
      }
      const present = new Set(paths)
      const held = new Set<string>()
      const ids = new Map<string, string[]>()
      for (const file of observed) {
        held.add(file.path)
        const known = ids.get(file.path)
        if (!known) {
          ids.set(file.path, [file.id])
          continue
        }
        // The copy a person reviewed is the one the destination shows as current,
        // so it answers first: a path can carry older versions, and replacing one
        // of those asks the destination to remove a copy nobody chose.
        if (file.isCurrent) known.unshift(file.id)
        else known.push(file.id)
      }
      const decided = new Set([...skips, ...replacements, ...versions])
      const existing = [...held].filter((path) => present.has(path))
      return {
        skipped: skips,
        replaced: replacements,
        versioned: versions,
        unresolved: existing.filter((path) => !decided.has(path)),
        // A reviewed replacement whose file the destination no longer shows cannot
        // be carried out as written: the destination would be asked to replace
        // something nobody looked at.
        stale: replacements.filter((path) => !held.has(path)),
        idsFor: (path: string) => ids.get(path) ?? []
      }
    }, [observed, plan])

  /**
   * Save one complete answer.
   *
   * Every press sends the whole picture (skips, versions and replacements), so
   * the coordinator reads one complete review, with nothing left unstated. A list is only sent when the destination can carry it out, and a
   * path with no observation at the destination is refused before anything is
   * saved: a replacement needs an id somebody saw.
   */
  const decide = useCallback(
    async (
      nextSkips: string[],
      nextVersions: string[],
      nextReplacements: string[]
    ) => {
      if (!plan || !coordinator) return plan
      const replacementChoices = nextReplacements.map((path) => ({
        path,
        observedId: idsFor(path)[0] ?? ''
      }))
      if (replacementChoices.some((choice) => !choice.observedId))
        throw new Error('Check the destination again before replacing a file')
      const versionChoices = nextVersions.map((path) => ({
        path,
        observedIds: idsFor(path)
      }))
      if (versionChoices.some((choice) => !choice.observedIds.length))
        throw new Error('Check the destination again before adding a version')
      let next = await coordinator.setCollisionSkips(plan, nextSkips)
      if (versionChoices.length || versioned.length) {
        if (!writer?.versions)
          throw new Error(
            'This destination can’t add another version of a file'
          )
        next = await coordinator.setCollisionVersionAdds(
          next,
          writer,
          versionChoices
        )
      }
      if (replacementChoices.length || replaced.length) {
        if (!writer?.overwrite)
          throw new Error('This destination can’t replace an existing file')
        next = await coordinator.setCollisionOverwrites(
          next,
          writer,
          replacementChoices
        )
      }
      return next
    },
    [coordinator, idsFor, plan, replaced, versioned, writer]
  )

  const run = useCallback(
    async (
      work: () => Promise<ByteTransferPlan | null>,
      said: string,
      doing: ChoiceActivity
    ) => {
      if (busy) return
      setActivity(doing)
      setResult(null)
      try {
        const next = await work()
        if (next) onPlan(next)
        setResult({
          tone: ChoiceTone.Ok,
          message: `${said} Nothing was copied.`
        })
      } catch (cause) {
        setResult({ tone: ChoiceTone.Error, message: messageOf(cause) })
      } finally {
        setActivity(null)
      }
    },
    [busy, onPlan]
  )

  const choose = useCallback(
    async (path: string, decision: Decision) => {
      const lists = chosenLists(decision, path, {
        skipped,
        versioned,
        replaced
      })
      const changed =
        lists.skips.join() !== skipped.join() ||
        lists.versions.join() !== versioned.join() ||
        lists.replacements.join() !== replaced.join()
      await run(
        () => decide(lists.skips, lists.versions, lists.replacements),
        choiceSentence(decision),
        activityFor(decision, changed ? 1 : 0)
      )
    },
    [decide, replaced, run, skipped, versioned]
  )

  const choosePaths = useCallback(
    async (paths: readonly string[], decision: Decision) => {
      let lists = {
        skips: skipped,
        versions: versioned,
        replacements: replaced
      }
      for (const path of paths)
        lists = chosenLists(decision, path, {
          skipped: lists.skips,
          versioned: lists.versions,
          replaced: lists.replacements
        })
      await run(
        () => decide(lists.skips, lists.versions, lists.replacements),
        choiceSentence(decision),
        activityFor(decision, paths.length)
      )
    },
    [decide, replaced, run, skipped, versioned]
  )

  const chooseAll = useCallback(
    async (decision: Decision, undoes?: 'skips' | 'replacements') => {
      const lists = bulkLists(decision, {
        undoes,
        skipped,
        versioned,
        replaced,
        unresolved
      })
      await run(
        () => decide(lists.skips, lists.versions, lists.replacements),
        bulkSentence(decision, undoes),
        activityFor(decision, unresolved.length)
      )
    },
    [decide, replaced, run, skipped, unresolved, versioned]
  )

  const decisionFor = (path: string): Decision => {
    if (skipped.includes(path)) return Decision.Skip
    if (replaced.includes(path)) return Decision.Replace
    if (versioned.includes(path)) return Decision.Version
    return Decision.None
  }

  return {
    unresolved,
    skipped,
    replaced,
    versioned,
    stale,
    capabilities,
    activity,
    busy,
    result,
    decisionFor,
    choose,
    choosePaths,
    chooseAll
  }
}
