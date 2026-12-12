import { ItemState, type TransferItem, OUTCOME } from '@sozos/contracts'
import { itemOutcome } from '@sozos/transfer'

/**
 * What the run screen can say, derived from what it can see.
 *
 * This repo's `TransferProgress` carries no `status`: the snapshot is an
 * observation record, and the lifecycle belongs to the run slice and the
 * engine. So the screen reads its state off three things it does have:
 * whether the engine is still executing, whether a pause was asked for, and what
 * each item's last durable answer was. A status field would be a second copy of
 * those facts to keep in agreement.
 */

/** A write is happening now; its last durable answer describes an earlier moment. */
function liveWrite(item: TransferItem, isExecuting: boolean): boolean {
  return (
    isExecuting &&
    item.state === ItemState.InProgress &&
    item.outcome === undefined
  )
}

/** What a row is allowed to say: a live write has no outcome yet. */
export function outcomeOf(
  item: TransferItem,
  isExecuting: boolean
): ReturnType<typeof itemOutcome> {
  return liveWrite(item, isExecuting) ? undefined : itemOutcome(item)
}

export interface RunCounts {
  confirmed: number
  importing: number
  unknown: number
  pending: number
  /** Files whose copy is streaming right now; a pause waits for these. */
  stillCopying: number
  /** Files the destination said it did not write. */
  notCommitted: number
}

/**
 * The counts behind the pills, the bar and the headline.
 *
 * Every number is per file: bytes confirm nothing, and a run that copied zero-byte
 * files has still copied files.
 */
export function countRun(
  items: readonly TransferItem[],
  isExecuting: boolean
): RunCounts {
  const outcomes = items.map((item) => outcomeOf(item, isExecuting))
  const live = items.map((item) => liveWrite(item, isExecuting))
  return {
    confirmed: outcomes.filter((outcome) => outcome === OUTCOME.committed)
      .length,
    importing: live.filter(Boolean).length,
    unknown: outcomes.filter((outcome) => outcome === OUTCOME.unknown).length,
    pending: items.filter((item) => item.state === ItemState.Pending).length,
    stillCopying: items.filter(
      (item) =>
        item.state === ItemState.InProgress && item.outcome === undefined
    ).length,
    notCommitted: outcomes.filter(
      (outcome) => outcome === OUTCOME.knownNotCommitted
    ).length
  }
}

export interface PreviewCounts {
  total: number
  confirmed: number
  waiting: number
  needsChecking: number
  unavailable: number
  incomplete: boolean
}

export function countPreviews(
  states: readonly (
    'confirmed' | 'waiting' | 'needs-checking' | 'unavailable'
  )[]
): PreviewCounts {
  return {
    total: states.length,
    confirmed: states.filter((state) => state === 'confirmed').length,
    waiting: states.filter((state) => state === 'waiting').length,
    needsChecking: states.filter((state) => state === 'needs-checking').length,
    unavailable: states.filter((state) => state === 'unavailable').length,
    incomplete: states.some((state) => state !== 'confirmed')
  }
}

/**
 * The screen's phase, in the order the answers matter.
 *
 * While the engine is executing, the run is the subject: preparing, running, or
 * waiting to pause. Once it stops, the result is the subject, and a file that
 * cannot be confirmed outranks one that is still waiting: the
 * unconfirmed file is the question a person has to answer before anything else.
 */
export enum RunPhase {
  Nothing = 'nothing',
  Preparing = 'preparing',
  Running = 'running',
  Pausing = 'pausing',
  Paused = 'paused',
  Interrupted = 'interrupted',
  Checking = 'checking',
  Unconfirmed = 'unconfirmed',
  Previews = 'previews',
  Complete = 'complete'
}

export function runPhase(facts: {
  isExecuting: boolean
  hasSnapshot: boolean
  pauseRequested: boolean
  counts: RunCounts
  /** Every importable file committed: the copies are done, whatever else is. */
  originalsComplete: boolean
  previewIncomplete: boolean
}): RunPhase {
  const { isExecuting, hasSnapshot, pauseRequested, counts } = facts
  if (isExecuting) {
    if (!hasSnapshot) return RunPhase.Preparing
    // A pause is honoured between files, so a copy still streaming is the only
    // thing standing between the request and the pause taking effect.
    if (pauseRequested)
      return counts.stillCopying > 0 ? RunPhase.Pausing : RunPhase.Paused
    return RunPhase.Running
  }
  if (!hasSnapshot) return RunPhase.Nothing
  if (facts.originalsComplete)
    return facts.previewIncomplete ? RunPhase.Previews : RunPhase.Complete
  if (counts.unknown > 0) return RunPhase.Checking
  if (counts.pending > 0) return RunPhase.Interrupted
  return RunPhase.Unconfirmed
}

/**
 * Whether the run has ended: nothing is copying, and no control in the card can
 * move it. A pause is not an end — the engine that paused it is still holding the
 * job, and Continue is the press that ends the pause.
 */
export function isStopped(phase: RunPhase): boolean {
  switch (phase) {
    case RunPhase.Nothing:
    case RunPhase.Preparing:
    case RunPhase.Running:
    case RunPhase.Pausing:
    case RunPhase.Paused:
      return false
    case RunPhase.Interrupted:
    case RunPhase.Checking:
    case RunPhase.Unconfirmed:
    case RunPhase.Previews:
    case RunPhase.Complete:
      return true
  }
}

/** The one line under the title that says what keeping the tab open buys. */
export function leadFor(phase: RunPhase): string | undefined {
  if (phase === RunPhase.Previews)
    return 'Keep this tab open while image previews are made.'
  // Pausing counts: the file already streaming is still arriving until it lands.
  if (
    phase === RunPhase.Preparing ||
    phase === RunPhase.Running ||
    phase === RunPhase.Pausing
  )
    return 'Keep this tab open while your files are copied.'
  return undefined
}

/** What the preview half of a finished import says, worst answer first. */
function previewHeadline(previews: PreviewCounts): string {
  if (previews.needsChecking > 0) return 'Some previews need checking'
  if (previews.waiting > 0) return 'Creating image previews…'
  return 'Some previews are unavailable'
}

export function headlineFor(
  phase: RunPhase,
  counts: RunCounts,
  previews: PreviewCounts
): string {
  switch (phase) {
    case RunPhase.Nothing:
      return 'Waiting to start…'
    case RunPhase.Preparing:
      return 'Preparing your import…'
    case RunPhase.Running:
      return 'Importing your files…'
    case RunPhase.Pausing:
      return counts.stillCopying > 1
        ? 'Pausing after these files finish'
        : 'Pausing after this file finishes'
    case RunPhase.Paused:
      return 'Import paused'
    case RunPhase.Interrupted:
      return 'The import was interrupted. Some files are still waiting.'
    case RunPhase.Checking:
      return 'Some files need checking'
    case RunPhase.Unconfirmed:
      return 'Some files were not confirmed'
    case RunPhase.Previews:
      return previewHeadline(previews)
    case RunPhase.Complete:
      return 'Import complete'
  }
}

/**
 * Live source bytes for one item.
 *
 * This bar measures reading, and reading can finish before the copy does: the block
 * still has to be sent and pinned. It therefore stops at 99 and the
 * note under it changes subject.
 */
export function readProgress(
  bytes: number | undefined,
  size: number
): {
  size: number
  bytes: number | undefined
  complete: boolean
  percent: number
} {
  const read =
    bytes === undefined ? undefined : Math.max(0, Math.min(bytes, size))
  const complete = read !== undefined && read >= size
  return { size, bytes: read, complete, percent: percentOf(read, size) }
}

/**
 * What one group of files is doing.
 *
 * A group is one commit, so its state is a fact about its members and nothing
 * else: every file confirmed, some write nobody can account for, a write in
 * flight, queued behind an earlier group, or a count of what has landed. The
 * group is the only place all of those are true at once, so the answer is named
 * here rather than spelled as a four-deep conditional in the markup.
 */
export enum GroupState {
  Confirmed = 'confirmed',
  /** Members whose last write nobody can account for. */
  Checking = 'checking',
  /** A block of this group is on its way to Sia. */
  Sending = 'sending',
  /** The group is being read from the source, with no block open yet. */
  Reading = 'reading',
  Waiting = 'waiting',
  /** Some members landed and the rest have not. */
  Partial = 'partial'
}

export interface GroupReadings {
  state: GroupState
  /** Files the group holds. */
  files: number
  /** Members the destination confirmed. */
  confirmed: number
  /** Members whose last write nobody can account for. */
  unknown: number
}

/**
 * The bar's percentage: a missing reading is zero, a complete one stops at 99 so
 * the hundredth percent belongs to the confirmation rather than the transfer.
 */
function percentOf(read: number | undefined, size: number): number {
  if (read === undefined || size <= 0) return 0
  if (read >= size) return 99
  return Math.max(1, Math.min(99, Math.floor((read / size) * 100)))
}

export function groupState(
  members: readonly TransferItem[],
  facts: {
    isExecuting: boolean
    /** A block of this group has been opened, so the write has started. */
    sending: boolean
  }
): GroupReadings {
  const outcomes = members.map((member) => outcomeOf(member, facts.isExecuting))
  const confirmed = outcomes.filter(
    (outcome) => outcome === OUTCOME.committed
  ).length
  const unknown = outcomes.filter(
    (outcome) => outcome === OUTCOME.unknown
  ).length
  const active = members.some((member) => member.state === ItemState.InProgress)
  const waiting =
    !active &&
    members.every(
      (member) => member.state === ItemState.Pending && !member.outcome
    )
  // One reading per group, decided in the order the answers become certain.
  let state = GroupState.Partial
  if (confirmed === members.length) state = GroupState.Confirmed
  else if (unknown > 0) state = GroupState.Checking
  else if (active)
    state = facts.sending ? GroupState.Sending : GroupState.Reading
  else if (waiting) state = GroupState.Waiting
  return { state, files: members.length, confirmed, unknown }
}

/** The group's state as a sentence. A count of members appears where it is news. */
export function groupStateLabel(readings: GroupReadings): string {
  switch (readings.state) {
    case GroupState.Confirmed:
      return 'Confirmed'
    case GroupState.Checking:
      return `${readings.unknown} ${readings.unknown === 1 ? 'needs' : 'need'} checking`
    case GroupState.Sending:
      return 'Sending to Sia'
    case GroupState.Reading:
      return 'Reading from your drive'
    case GroupState.Waiting:
      return 'Waiting to start'
    case GroupState.Partial:
      return `${readings.confirmed} of ${readings.files} confirmed`
  }
}

/**
 * The state's colour, and the weight of the group's own name.
 *
 * Two lookups rather than two conditionals, so a new state is a row here and not
 * a branch someone has to find in the markup.
 */
export const GROUP_TONE: Record<GroupState, string> = {
  [GroupState.Confirmed]: 'text-accent-ink',
  [GroupState.Checking]: 'text-warn-ink-soft',
  [GroupState.Waiting]: 'text-ink-faint',
  [GroupState.Sending]: '',
  [GroupState.Reading]: '',
  [GroupState.Partial]: ''
}

export const GROUP_NAME_WEIGHT: Record<GroupState, string> = {
  [GroupState.Confirmed]: 'font-semibold text-foreground',
  [GroupState.Checking]: 'font-semibold text-foreground',
  [GroupState.Sending]: 'font-semibold text-foreground',
  [GroupState.Reading]: 'font-semibold text-foreground',
  [GroupState.Partial]: 'font-semibold text-foreground',
  [GroupState.Waiting]: 'font-mild text-ink-muted'
}
