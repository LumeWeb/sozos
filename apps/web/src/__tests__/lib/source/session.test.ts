import { describe, expect, it } from 'vitest'
import { SignInKind } from '@sozos/cloud'
import {
  AttemptAt,
  idleSession,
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
  kind: 'chosen',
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
      kind: 'failed',
      drive: 'drive-a',
      message: 'That server did not answer.'
    })
    expect(viewOf(failed).ask?.error).toBe('That server did not answer.')
  })

  it('keeps a form open while the connection it belongs to runs', () => {
    // The error a form reports lands beside the field that caused it, so the dialog
    // outlives the press that submitted it.
    const running = nextSession(chosen, { kind: 'started', drive: 'drive-a' })
    expect(viewOf(running).connecting).toBe('drive-a')
    expect(viewOf(running).ask?.drive).toBe('drive-a')
  })

  it('lets a paused attempt outlive the call that paused it', () => {
    const paused = nextSession(chosen, { kind: 'paused', drive: 'drive-a' })
    expect(viewOf(paused).readyFor).toBe('drive-a')
    expect(settle(paused)).toBe(paused)
  })

  it('ends an attempt that was in flight when it settles', () => {
    const running = nextSession(chosen, { kind: 'started', drive: 'drive-a' })
    expect(settle(running)).toEqual({
      ...running,
      attempt: { at: AttemptAt.Idle }
    })
  })

  it('closes the dialog and forgets the drive once the drive connects', () => {
    const running = nextSession(chosen, { kind: 'started', drive: 'drive-a' })
    expect(nextSession(running, { kind: 'connected' })).toEqual(idleSession)
  })

  it('reads a lapsed session as its own state, naming the drive', () => {
    const expired = nextSession(idleSession, {
      kind: 'expired',
      drive: 'drive-a'
    })
    expect(viewOf(expired).expiredProvider).toBe('drive-a')
    expect(viewOf(expired).connecting).toBeNull()
  })

  it('reads a refusal as a problem rather than an outcome of an attempt', () => {
    const refused = nextSession(idleSession, { kind: 'refused', problem })
    expect(viewOf(refused).problem).toEqual(problem)
    expect(viewOf(refused).connecting).toBeNull()
    expect(viewOf(refused).ask).toBeNull()
  })

  it('lets choosing a drive answer the last refusal', () => {
    const refused = nextSession(idleSession, { kind: 'refused', problem })
    expect(
      viewOf(
        nextSession(refused, {
          kind: 'chosen',
          drive: 'drive-a',
          request: form
        })
      ).problem
    ).toBeNull()
  })

  it('forgets the dialog and the drive when the person cancels', () => {
    expect(nextSession(chosen, { kind: 'cancelled' })).toEqual(idleSession)
    const paused = nextSession(chosen, { kind: 'paused', drive: 'drive-a' })
    expect(nextSession(paused, { kind: 'cancelled' })).toEqual(idleSession)
  })

  it('ignores an answer meant for a dialog that is no longer open', () => {
    expect(
      nextSession(idleSession, {
        kind: 'answered',
        drive: 'drive-a',
        error: 'late'
      })
    ).toBe(idleSession)
  })

  it('never leaves two attempts standing at once', () => {
    const events: SessionEvent[] = [
      { kind: 'chosen', drive: 'a', request: form },
      { kind: 'started', drive: 'a' },
      { kind: 'paused', drive: 'a' },
      { kind: 'answered', drive: 'a', error: 'x' },
      { kind: 'refused', problem },
      { kind: 'expired', drive: 'a' },
      { kind: 'cancelled' }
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
