/**
 * The guard's state, and every way it moves.
 *
 * The provider's two effects only ever report a route and whether work is in
 * flight, so the whole door is one table of transitions over one value.
 */

/**
 * What the guard knows while it stands in the way.
 *
 * `armed` says a transfer was in flight while the status screen was up, and only
 * a transfer that has stopped clears it. `left` says the person answered the
 * question and is on their way, and only arriving back at the status screen
 * clears that. `target` is where they were going; it is also the question being
 * open, because the two are set together and cleared together.
 */
export interface LeaveState {
  armed: boolean
  left: boolean
  target: string | null
}

/** The two facts that hold the door: the transfer is running, and the person left. */
/** Whether the door is held at all: a transfer was running and nobody left. */
export const guarding = (state: LeaveState) => state.armed && !state.left

/** Nothing has happened yet. */
export const IDLE: LeaveState = { armed: false, left: false, target: null }

export enum LeaveAction {
  /** The route changed, or the transfer started or stopped. */
  Route = 'route',
  /** A person is leaving the status screen while work is in flight. */
  Attempt = 'attempt',
  Stay = 'stay',
  Leave = 'leave'
}

export type LeaveEvent =
  | { kind: LeaveAction.Route; onStatus: boolean; copying: boolean }
  | { kind: LeaveAction.Attempt; target: string }
  | { kind: LeaveAction.Stay }
  | { kind: LeaveAction.Leave }

/**
 * The guard's state after one event, and nothing else.
 *
 * Every transition is here, so the
 * question "can the door open" is one function of one value: entering the status
 * screen arms the door and forgets the last answer, leaving it disarms a door
 * that was never armed, and a transfer that stops disarms it wherever the person
 * is. The question goes with the work: a dialog asking about a transfer that has
 * stopped covers the report it exists to protect.
 */
export function leaveReducer(state: LeaveState, event: LeaveEvent): LeaveState {
  switch (event.kind) {
    case LeaveAction.Route:
      if (event.onStatus)
        // A blocked attempt lands back here, so arriving on the status screen is
        // not the person answering: the question stays while the work does.
        return {
          armed: event.copying,
          left: false,
          target: event.copying ? state.target : null
        }
      return event.copying ? state : { ...state, armed: false, target: null }
    case LeaveAction.Attempt:
      // A question already on screen keeps the destination it was opened for.
      return state.target === null ? { ...state, target: event.target } : state
    case LeaveAction.Stay:
      return { ...state, target: null }
    case LeaveAction.Leave:
      return { ...state, target: null, left: true }
  }
}
