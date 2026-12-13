import type { PickRequest } from '@sozos/cloud'
import type { LocalTree } from '@sozos/local-files'
import {
  treeOfDrop,
  treeOfInput,
  type DroppedData,
  type Reading
} from './local-pick'
import { mergeSelection } from './local-selection'

/**
 * The rules of picking: what one pick, one drop, and one merge answer.
 *
 * They are here rather than in the control because a rule a person can be wrong
 * about is worth reading on its own: a dismissal says nothing, an empty pick says
 * something, and a path two picks both claim refuses the second and keeps the first.
 */

/** How reading a pick or a drop ended. */
export enum PickReadState {
  /** Something arrived, and it can be copied. */
  Ready = 'ready',
  /** Something arrived, and there was nothing in it to copy. */
  Empty = 'empty',
  /** Nothing arrived because nobody chose anything: the picker was dismissed. */
  Dismissed = 'dismissed'
}

/** What reading a pick or a drop produced. */
export type PickRead =
  | { at: PickReadState.Ready; tree: LocalTree }
  | { at: PickReadState.Empty; problem: string }
  | { at: PickReadState.Dismissed }

/** The native picker, as the control takes it: a seam a screen can be driven through. */
export type Picker = (
  request: PickRequest,
  folders: boolean
) => Promise<File[] | null>

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/**
 * Reads what the native picker answered.
 *
 * `null` is a dismissal and says nothing; an empty list is a folder that held no
 * files, which is something a person did and has to be told about.
 */
export async function readPick(
  pick: Picker,
  request: PickRequest,
  folders: boolean
): Promise<PickRead> {
  try {
    const files = await pick(request, folders)
    if (files === null) return { at: PickReadState.Dismissed }
    if (files.length === 0)
      return {
        at: PickReadState.Empty,
        problem: 'Nothing that can be copied was in that pick.'
      }
    return { at: PickReadState.Ready, tree: treeOfInput(files) }
  } catch (cause) {
    return { at: PickReadState.Empty, problem: messageOf(cause) }
  }
}

/**
 * Reads what a drop answered.
 *
 * A browser that hands over no entries and no files, or a folder that held none,
 * would otherwise connect a drive with nothing to review in it.
 */
/** What a reading that was stopped before it read anything says. */
export const PICK_STOPPED = 'Reading stopped before any file was read.'

export async function readDrop(
  data: DroppedData,
  reading: Reading = {}
): Promise<PickRead> {
  try {
    const tree = await treeOfDrop(data, reading)
    if (tree.files.size === 0 && reading.signal?.aborted)
      return { at: PickReadState.Empty, problem: PICK_STOPPED }
    if (tree.files.size === 0)
      return {
        at: PickReadState.Empty,
        problem: 'Nothing that can be copied was dropped.'
      }
    return { at: PickReadState.Ready, tree }
  } catch (cause) {
    // Two different files that resolve to one path arrive here, and the message
    // names the path so the person can tell which pick to undo.
    return { at: PickReadState.Empty, problem: messageOf(cause) }
  }
}

/** How adding a tree to the selection ended. */
export enum PickAddState {
  /** The tree became part of the selection. */
  Added = 'added',
  /** A path was claimed twice by different files, and nothing changed. */
  Refused = 'refused'
}

/** What adding a tree to the selection produced. */
export type Added =
  | { at: PickAddState.Added; selection: LocalTree }
  | { at: PickAddState.Refused; problem: string }

/**
 * Adds a pick to what is held, or says why it could not be added.
 *
 * A refusal leaves the selection as it stood: the person keeps what they picked and
 * reads the path that collided. The merge answers with a new tree so a caller
 * holding it as state sees the second pick.
 */
export function addToSelection(held: LocalTree | null, tree: LocalTree): Added {
  try {
    return { at: PickAddState.Added, selection: mergeSelection(held, tree) }
  } catch (cause) {
    return { at: PickAddState.Refused, problem: messageOf(cause) }
  }
}
