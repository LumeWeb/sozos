import { expect, it } from 'vitest'
import { AccountMode } from '@/target-registry'
import {
  attemptReducer,
  AttemptAction,
  DestinationStage,
  IDLE_ATTEMPT,
  WordCopy
} from '@/components/steps/destination/destination-state'
import type { AttemptState } from '@/components/steps/destination/destination-state'

/**
 * Every stage a connection attempt moves through, and what it carries.
 *
 * The hook around this reducer does round trips and popups; the sequence is
 * here, so a stage that cannot be reached or a field that outlives the attempt
 * fails in one place.
 */

const at = (stage: DestinationStage): AttemptState => ({
  ...IDLE_ATTEMPT,
  stage
})

it('starts by asking which account mode to use', () => {
  expect(IDLE_ATTEMPT.stage).toBe(DestinationStage.Select)
  expect(
    attemptReducer(IDLE_ATTEMPT, {
      kind: AttemptAction.Chose,
      mode: AccountMode.Create
    })
  ).toEqual({
    ...IDLE_ATTEMPT,
    mode: AccountMode.Create,
    stage: DestinationStage.Phrase
  })
})

it('spends the last answer when a mode is chosen again', () => {
  expect(
    attemptReducer(
      {
        ...at(DestinationStage.Phrase),
        mode: AccountMode.Create,
        copy: WordCopy.Failed,
        error: 'Could not copy'
      },
      { kind: AttemptAction.Chose, mode: AccountMode.Existing }
    )
  ).toEqual({
    ...IDLE_ATTEMPT,
    mode: AccountMode.Existing,
    stage: DestinationStage.Phrase
  })
})

it('keeps the words it generated with the attempt that generated them', () => {
  expect(
    attemptReducer(at(DestinationStage.Phrase), {
      kind: AttemptAction.Words,
      words: 'one two three'
    })
  ).toEqual({ ...at(DestinationStage.Phrase), generatedWords: 'one two three' })
})

it('says whether the words were copied without leaving the stage', () => {
  expect(
    attemptReducer(at(DestinationStage.Phrase), {
      kind: AttemptAction.Copied,
      outcome: WordCopy.Copied
    })
  ).toEqual({ ...at(DestinationStage.Phrase), copy: WordCopy.Copied })
})

it('moves to the approval only once the app has answered with a URL', () => {
  expect(
    attemptReducer(at(DestinationStage.Connecting), {
      kind: AttemptAction.Asked,
      url: 'https://approve.example'
    })
  ).toEqual({
    ...at(DestinationStage.Approval),
    approvalUrl: 'https://approve.example',
    tabOpened: false
  })
})

it('reports a refused popup without moving the stage', () => {
  expect(
    attemptReducer(at(DestinationStage.Approval), {
      kind: AttemptAction.Problem,
      message: 'Your browser blocked the approval tab.'
    })
  ).toEqual({
    ...at(DestinationStage.Approval),
    error: 'Your browser blocked the approval tab.'
  })
})

it('spends the last error when a round trip starts', () => {
  expect(
    attemptReducer(
      { ...at(DestinationStage.Approval), error: 'Could not open the tab' },
      { kind: AttemptAction.Requesting }
    )
  ).toEqual(at(DestinationStage.Connecting))
})

it('waits, then finishes, when the app approves', () => {
  const waiting = attemptReducer(at(DestinationStage.Approval), {
    kind: AttemptAction.Waiting
  })
  expect(waiting.stage).toBe(DestinationStage.Waiting)
  expect(attemptReducer(waiting, { kind: AttemptAction.Approved }).stage).toBe(
    DestinationStage.Finish
  )
})

it('connects once the words are accepted and forgets them', () => {
  expect(
    attemptReducer(
      { ...at(DestinationStage.Connecting), generatedWords: 'one two three' },
      { kind: AttemptAction.Connected }
    )
  ).toEqual({ ...at(DestinationStage.Complete), generatedWords: '' })
})

it('stops at the stage the refusal belongs to', () => {
  expect(
    attemptReducer(at(DestinationStage.Connecting), {
      kind: AttemptAction.Failed,
      stage: DestinationStage.Finish,
      message: 'That account is already in use'
    }).stage
  ).toBe(DestinationStage.Finish)
  expect(
    attemptReducer(at(DestinationStage.Connecting), {
      kind: AttemptAction.Failed,
      stage: DestinationStage.Failed,
      message: 'Could not connect the app'
    })
  ).toEqual({
    ...at(DestinationStage.Failed),
    error: 'Could not connect the app'
  })
})

it('closes, and starts from nothing once the connection is gone', () => {
  const closing = attemptReducer(
    {
      ...at(DestinationStage.Approval),
      approvalUrl: 'https://approve.example'
    },
    { kind: AttemptAction.Closing }
  )
  expect(closing.stage).toBe(DestinationStage.Closing)
  expect(attemptReducer(closing, { kind: AttemptAction.Reset })).toEqual(
    IDLE_ATTEMPT
  )
})
