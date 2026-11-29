import type { AccountMode } from '@/target-registry'

/**
 * One connection attempt, and every way it moves.
 *
 * The stages are a sequence, not a set of flags: a person chooses an account
 * mode, reads the words that are its identity, asks the app for approval, waits,
 * and either connects or is told why not. Folding that into one value means the
 * screen cannot be in two stages at once, and every transition is readable in
 * one place instead of spread across thirty setters that clear an error the next
 * one sets.
 */

/** Where the attempt has got to. */
export enum DestinationStage {
  Select = 'select',
  Phrase = 'phrase',
  Connecting = 'connecting',
  Approval = 'approval',
  Waiting = 'waiting',
  Finish = 'finish',
  Complete = 'complete',
  Failed = 'failed',
  Closing = 'closing'
}

/** What the copy button last said, if it was pressed. */
export enum WordCopy {
  Copied = 'copied',
  Failed = 'failed'
}

/** The attempt: the stage it is in, and what that stage carries. */
export interface AttemptState {
  stage: DestinationStage
  mode: AccountMode | null
  generatedWords: string
  approvalUrl: string
  tabOpened: boolean
  error: string
  copy: WordCopy | null
}

/** Nothing asked for yet. */
export const IDLE_ATTEMPT: AttemptState = {
  stage: DestinationStage.Select,
  mode: null,
  generatedWords: '',
  approvalUrl: '',
  tabOpened: false,
  error: '',
  copy: null
}

export enum AttemptAction {
  /** An account mode was chosen that this app offers. */
  Chose = 'chose',
  Words = 'words',
  /** A popup or a tab was refused; the stage does not move. */
  Problem = 'problem',
  /** A round trip is starting: whatever the last one said is spent. */
  Requesting = 'requesting',
  Asked = 'asked',
  Waiting = 'waiting',
  Approved = 'approved',
  Copied = 'copied',
  Opened = 'opened',
  Connected = 'connected',
  /** The attempt stopped, at the stage the refusal belongs to. */
  Failed = 'failed',
  Closing = 'closing',
  Reset = 'reset'
}

export type AttemptEvent =
  | { kind: AttemptAction.Chose; mode: AccountMode }
  | { kind: AttemptAction.Words; words: string }
  | { kind: AttemptAction.Problem; message: string }
  | { kind: AttemptAction.Requesting }
  | { kind: AttemptAction.Asked; url: string }
  | { kind: AttemptAction.Waiting }
  | { kind: AttemptAction.Approved }
  | { kind: AttemptAction.Copied; outcome: WordCopy }
  | { kind: AttemptAction.Opened }
  | { kind: AttemptAction.Connected }
  | { kind: AttemptAction.Failed; message: string; stage: DestinationStage }
  | { kind: AttemptAction.Closing }
  | { kind: AttemptAction.Reset }

/** The attempt after one event, and nothing else. */
export function attemptReducer(
  state: AttemptState,
  event: AttemptEvent
): AttemptState {
  switch (event.kind) {
    case AttemptAction.Chose:
      return {
        ...state,
        mode: event.mode,
        stage: DestinationStage.Phrase,
        error: '',
        copy: null
      }
    case AttemptAction.Words:
      return { ...state, generatedWords: event.words }
    case AttemptAction.Problem:
      return { ...state, error: event.message }
    case AttemptAction.Requesting:
      return { ...state, stage: DestinationStage.Connecting, error: '' }
    case AttemptAction.Asked:
      return {
        ...state,
        approvalUrl: event.url,
        tabOpened: false,
        stage: DestinationStage.Approval
      }
    case AttemptAction.Waiting:
      return { ...state, stage: DestinationStage.Waiting, error: '' }
    case AttemptAction.Approved:
      return { ...state, stage: DestinationStage.Finish }
    case AttemptAction.Copied:
      return { ...state, copy: event.outcome }
    case AttemptAction.Opened:
      return { ...state, tabOpened: true, error: '' }
    case AttemptAction.Connected:
      return {
        ...state,
        generatedWords: '',
        stage: DestinationStage.Complete
      }
    case AttemptAction.Failed:
      return { ...state, stage: event.stage, error: event.message }
    case AttemptAction.Closing:
      return { ...state, stage: DestinationStage.Closing }
    case AttemptAction.Reset:
      return IDLE_ATTEMPT
  }
}
