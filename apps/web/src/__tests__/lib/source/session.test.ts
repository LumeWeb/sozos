import { describe, expect, it } from 'vitest'
import { SignInKind } from '@sozos/cloud'
import {
  AttemptAt,
  idleSession,
  SessionEventKind,
  nextSession,
  settle,
  viewOf,
  type Session,
  type SessionEvent
} from '@/lib/source/session'

const form = {
  kind: SignInKind.Prompt,
  prompt: {
    title: 'Server',
    description: 'Where it lives.',
    fields: [],
    submitLabel: 'Connect'
  }
} as const

const chosen: Session = nextSession(idleSession, {
  kind: SessionEventKind.Chosen,
  drive: 'drive-a',
  request: form
})

const problem = {
  name: 'drive-a',
  label: 'Drive A',
  headline: 'Cannot start',
  detail: 'No client id.'
}

describe('what a sign-in session is', () => {
  it('starts with nothing attempted and nothing asked', () => {
    expect(viewOf(idleSession)).toEqual({
      attempt: AttemptAt.Idle,
      connecting: null,
      readyFor: null,
      expiredProvider: null,
      ask: null,
      problem: null
    })
  })

  it('holds the drive that is asking, and its own last answer', () => {
    expect(viewOf(chosen).ask).toEqual({
      drive: 'drive-a',
      request: form,
      error: null
    })
    const failed = nextSession(chosen, {
      kind: SessionEventKind.Failed,
      drive: 'drive-a',
      message: 'That server did not answer.'
    })
    expect(viewOf(failed).ask?.error).toBe('That server did not answer.')
  })

  it('keeps a form open while the connection it belongs to runs', () => {
    // The error a form reports lands beside the field that caused it, so the dialog
    // outlives the press that submitted it.
    const running = nextSession(chosen, {
      kind: SessionEventKind.Started,
      drive: 'drive-a'
    })
    expect(viewOf(running).connecting).toBe('drive-a')
    expect(viewOf(running).ask?.drive).toBe('drive-a')
  })

  it('lets a paused attempt outlive the call that paused it', () => {
    const paused = nextSession(chosen, {
      kind: SessionEventKind.Paused,
      drive: 'drive-a'
    })
    expect(viewOf(paused).readyFor).toBe('drive-a')
    expect(settle(paused)).toBe(paused)
  })

  it('ends an attempt that was in flight when it settles', () => {
    const running = nextSession(chosen, {
      kind: SessionEventKind.Started,
      drive: 'drive-a'
    })
    expect(settle(running)).toEqual({
      ...running,
      attempt: { at: AttemptAt.Idle }
    })
  })

  it('closes the dialog and forgets the drive once the drive connects', () => {
    const running = nextSession(chosen, {
      kind: SessionEventKind.Started,
      drive: 'drive-a'
    })
    expect(nextSession(running, { kind: SessionEventKind.Connected })).toEqual(
      idleSession
    )
  })

  it('reads a lapsed session as its own state, naming the drive', () => {
    const expired = nextSession(idleSession, {
      kind: SessionEventKind.Expired,
      drive: 'drive-a'
    })
    expect(viewOf(expired).expiredProvider).toBe('drive-a')
    expect(viewOf(expired).connecting).toBeNull()
  })

  it('reads a refusal as a problem rather than an outcome of an attempt', () => {
    const refused = nextSession(idleSession, {
      kind: SessionEventKind.Refused,
      problem
    })
    expect(viewOf(refused).problem).toEqual(problem)
    expect(viewOf(refused).connecting).toBeNull()
    expect(viewOf(refused).ask).toBeNull()
  })

  it('lets choosing a drive answer the last refusal', () => {
    const refused = nextSession(idleSession, {
      kind: SessionEventKind.Refused,
      problem
    })
    expect(
      viewOf(
        nextSession(refused, {
          kind: SessionEventKind.Chosen,
          drive: 'drive-a',
          request: form
        })
      ).problem
    ).toBeNull()
  })

  it('forgets the dialog and the drive when the person cancels', () => {
    expect(nextSession(chosen, { kind: SessionEventKind.Cancelled })).toEqual(
      idleSession
    )
    const paused = nextSession(chosen, {
      kind: SessionEventKind.Paused,
      drive: 'drive-a'
    })
    expect(nextSession(paused, { kind: SessionEventKind.Cancelled })).toEqual(
      idleSession
    )
  })

  it('ignores an answer meant for a dialog that is no longer open', () => {
    expect(
      nextSession(idleSession, {
        kind: SessionEventKind.Answered,
        drive: 'drive-a',
        error: 'late'
      })
    ).toBe(idleSession)
  })

  it('never leaves two attempts standing at once', () => {
    const events: SessionEvent[] = [
      { kind: SessionEventKind.Chosen, drive: 'a', request: form },
      { kind: SessionEventKind.Started, drive: 'a' },
      { kind: SessionEventKind.Paused, drive: 'a' },
      { kind: SessionEventKind.Answered, drive: 'a', error: 'x' },
      { kind: SessionEventKind.Refused, problem },
      { kind: SessionEventKind.Expired, drive: 'a' },
      { kind: SessionEventKind.Cancelled }
    ]
    let session: Session = idleSession
    for (const event of events) {
      session = nextSession(session, event)
      session = settle(session)
      const view = viewOf(session)
      const standings = [
        view.connecting,
        view.readyFor,
        view.expiredProvider,
        view.problem
      ].filter((answer) => answer !== null)
      expect(standings.length).toBeLessThanOrEqual(1)
    }
  })
})

describe('an attempt that never started', () => {
  it('keeps its refusal when the call that refused it settles', () => {
    // The refusal is dispatched from inside the connection attempt, whose exit
    // always settles; a settle that cleared it would erase the only sentence
    // explaining why nothing started.
    const refused = nextSession(idleSession, {
      kind: SessionEventKind.Refused,
      problem
    })
    expect(settle(refused)).toBe(refused)
  })

  it('keeps a lapsed session when an unrelated attempt settles', () => {
    const expired = nextSession(idleSession, {
      kind: SessionEventKind.Expired,
      drive: 'drive-a'
    })
    expect(settle(expired)).toBe(expired)
  })

  it('tells the dialog it kept why the drive was refused', () => {
    // The card explains a refusal behind a modal backdrop, so a form left open
    // without the reason would resubmit the same values and be refused again with
    // nothing said in the dialog the person is looking at.
    const failed = settle(
      nextSession(chosen, {
        kind: SessionEventKind.Failed,
        drive: 'drive-a',
        message: 'That server did not answer.'
      })
    )
    const refused = nextSession(failed, {
      kind: SessionEventKind.Refused,
      problem
    })
    expect(viewOf(refused).problem).toEqual(problem)
    expect(viewOf(refused).ask).toEqual({
      drive: 'drive-a',
      request: form,
      error: 'Cannot start No client id.'
    })
  })
})
