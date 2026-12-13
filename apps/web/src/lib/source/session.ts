import type { SignInRequest } from '@sozos/cloud'
import type { ProviderProblem } from '@/lib/build-provider'

/**
 * A drive's sign-in, as one value: where the attempt stands, and what is being
 * asked.
 *
 * The two are separate because they are separate in the screen. A dialog stays open
 * while the connection it belongs to runs, so the failure that follows arrives
 * beside the field that caused it; and a drive that opens its own window has an
 * attempt with no dialog at all.
 *
 * Within each, one variant is true at a time, so a paused attempt cannot lose the
 * drive it paused for and nothing is left behind by the state before it.
 */

/** Where a sign-in attempt stands. */
export enum AttemptAt {
  /** Nothing is being attempted. */
  Idle = 'idle',
  /** A connection is running. `paused` is the click the card is offering. */
  InFlight = 'in-flight',
  /** This build cannot start the drive, so nothing was attempted. */
  Refused = 'refused',
  /** A stored session lapsed while nobody was looking. */
  Expired = 'expired'
}

export interface AttemptInFlight {
  at: AttemptAt.InFlight
  drive: string
  /**
   * Whether the attempt waits for a press to open its window. A paused attempt
   * outlives the call that paused it, because its preparation finished.
   */
  paused: boolean
}

export type Attempt =
  | { at: AttemptAt.Idle }
  | AttemptInFlight
  | { at: AttemptAt.Refused; problem: ProviderProblem }
  | { at: AttemptAt.Expired; drive: string }

/** A drive asking for its own answer, and what its last answer said. */
export interface Ask {
  drive: string
  request: SignInRequest
  /** What went wrong with the answer, in the drive's own words. */
  error: string | null
}

/** A sign-in: its attempt and its dialog, and nothing else. */
export interface Session {
  attempt: Attempt
  ask: Ask | null
}

export const idleSession: Session = {
  attempt: { at: AttemptAt.Idle },
  ask: null
}

/** What can happen to a sign-in. */
export enum SessionEventKind {
  /** A drive was chosen, and asks for its own answer before it can start. */
  Chosen = 'chosen',
  /** A connection begins. */
  Started = 'started',
  /** Its preparation finished, and the next press opens the connection. */
  Paused = 'paused',
  /** A drive whose answer stays on screen was refused, from the same dialog. */
  Answered = 'answered',
  /** The one answer that dialog asked for was accepted. */
  AnsweredClean = 'answered-clean',
  /** An attempt finished without connecting, and the dialog stays to say why. */
  Failed = 'failed',
  /** An attempt ended, and a paused one outlives the call that ended it. */
  Settle = 'settle',
  /** An attempt connected: nothing is left to say and nothing left to ask. */
  Connected = 'connected',
  /** This build cannot start the drive, so nothing was attempted. */
  Refused = 'refused',
  /** A stored session lapsed while nobody was looking. */
  Expired = 'expired',
  /** The person closed the dialog or abandoned the attempt. */
  Cancelled = 'cancelled'
}

/** Everything that can happen to a sign-in. */
export type SessionEvent =
  /** A drive was chosen, and asks for its own answer before it can start. */
  | { kind: SessionEventKind.Chosen; drive: string; request: SignInRequest }
  /** A connection begins. */
  | { kind: SessionEventKind.Started; drive: string }
  /** Its preparation finished, and the next press is what opens the connection. */
  | { kind: SessionEventKind.Paused; drive: string }
  /** A drive whose answer stays on screen was refused, from the same dialog. */
  | { kind: SessionEventKind.Answered; drive: string; error: string }
  /** The one answer that dialog asked for was accepted, so the field is not shown again. */
  | { kind: SessionEventKind.AnsweredClean; drive: string }
  /** An attempt finished without connecting, and the dialog stays to say why. */
  | { kind: SessionEventKind.Failed; drive: string; message: string }
  /**
   * An attempt ended. A paused attempt is the click the card is offering, so it
   * outlives the call that ended and stays as it was.
   */
  | { kind: SessionEventKind.Settle }
  /** An attempt connected: nothing is left to say and nothing left to ask. */
  | { kind: SessionEventKind.Connected }
  /** This build cannot start the drive, so nothing was attempted. */
  | { kind: SessionEventKind.Refused; problem: ProviderProblem }
  /** A stored session lapsed while nobody was looking. */
  | { kind: SessionEventKind.Expired; drive: string }
  /** The person closed the dialog or abandoned the attempt. */
  | { kind: SessionEventKind.Cancelled }

function askError(
  ask: Ask | null,
  drive: string,
  error: string | null
): Ask | null {
  return ask && ask.drive === drive ? { ...ask, error } : ask
}

/** The one session that follows one event. */
export function nextSession(session: Session, event: SessionEvent): Session {
  const { attempt, ask } = session
  switch (event.kind) {
    case SessionEventKind.Chosen:
      // Choosing another drive is the answer to the last refusal: the note explained
      // a sign-in the person is no longer attempting.
      return {
        attempt: { at: AttemptAt.Idle },
        ask: { drive: event.drive, request: event.request, error: null }
      }
    case SessionEventKind.Started:
      return {
        attempt: { at: AttemptAt.InFlight, drive: event.drive, paused: false },
        ask
      }
    case SessionEventKind.Paused:
      return {
        attempt: { at: AttemptAt.InFlight, drive: event.drive, paused: true },
        ask
      }
    case SessionEventKind.Answered:
    case SessionEventKind.AnsweredClean: {
      const answered = askError(
        ask,
        event.drive,
        event.kind === SessionEventKind.Answered ? event.error : null
      )
      // An answer for a dialog that is no longer open changes nothing.
      return answered === ask ? session : { attempt, ask: answered }
    }
    case SessionEventKind.Failed:
      return {
        attempt: { at: AttemptAt.Idle },
        ask: askError(ask, event.drive, event.message)
      }
    case SessionEventKind.Settle:
      return settle(session)
    case SessionEventKind.Connected:
      return idleSession
    case SessionEventKind.Refused:
      // The dialog is not what was refused: a form that was submitted stays open
      // with its values, so a retry does not begin from an empty screen. It also
      // has to be told why, because the card's own note sits behind its backdrop
      // and a silent form would resubmit the same refusal.
      return {
        attempt: { at: AttemptAt.Refused, problem: event.problem },
        ask: ask
          ? {
              ...ask,
              error: `${event.problem.headline} ${event.problem.detail}`
            }
          : ask
      }
    case SessionEventKind.Expired:
      return {
        attempt: { at: AttemptAt.Expired, drive: event.drive },
        ask: null
      }
    case SessionEventKind.Cancelled:
      return idleSession
  }
}

/**
 * Parts the screen reads out of a session.
 *
 * A paused attempt offers a click and is not busy; an attempt in flight is busy; a
 * dialog is open while its own attempt may be doing either.
 */
export interface SessionView {
  attempt: AttemptAt
  connecting: string | null
  readyFor: string | null
  expiredProvider: string | null
  ask: Ask | null
  problem: ProviderProblem | null
}

export function viewOf({ attempt, ask }: Session): SessionView {
  return {
    attempt: attempt.at,
    connecting:
      attempt.at === AttemptAt.InFlight && !attempt.paused
        ? attempt.drive
        : null,
    readyFor:
      attempt.at === AttemptAt.InFlight && attempt.paused
        ? attempt.drive
        : null,
    expiredProvider: attempt.at === AttemptAt.Expired ? attempt.drive : null,
    ask,
    problem: attempt.at === AttemptAt.Refused ? attempt.problem : null
  }
}

/**
 * The attempt a settle leaves behind.
 *
 * Only an attempt in flight settles: a paused one is the click the card is offering,
 * and a refusal or a lapsed session belongs to nothing that ended, so the exit of a
 * call must not clear the sentence it just wrote.
 */
export function settle(session: Session): Session {
  const { attempt } = session
  if (attempt.at !== AttemptAt.InFlight) return session
  if (attempt.paused) return session
  return { ...session, attempt: { at: AttemptAt.Idle } }
}
