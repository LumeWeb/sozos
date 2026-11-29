import { expect, it } from 'vitest'
import { LeaveAction, leaveReducer } from '@/components/layout/leave-state'

/**
 * Every way the door open, closes or forgets.
 *
 * The two effects that feed this reducer only ever report a route and a transfer
 * state, so the whole guard is a table of transitions. Stating them here keeps
 * the component tests about the dialog and this file about the machine.
 */

const idle = { armed: false, left: false, target: null }
const armed = { armed: true, left: false, target: null }

it('arms only on the status screen, and only while something is running', () => {
  expect(
    leaveReducer(idle, {
      kind: LeaveAction.Route,
      onStatus: true,
      copying: true
    })
  ).toEqual({ armed: true, left: false, target: null })
  expect(
    leaveReducer(idle, {
      kind: LeaveAction.Route,
      onStatus: true,
      copying: false
    })
  ).toEqual(idle)
  expect(
    leaveReducer(idle, {
      kind: LeaveAction.Route,
      onStatus: false,
      copying: true
    })
  ).toEqual(idle)
})

it('stays armed while the work runs from another screen', () => {
  expect(
    leaveReducer(armed, {
      kind: LeaveAction.Route,
      onStatus: false,
      copying: true
    })
  ).toEqual(armed)
})

it('disarms once nothing is running', () => {
  expect(
    leaveReducer(armed, {
      kind: LeaveAction.Route,
      onStatus: false,
      copying: false
    })
  ).toEqual(idle)
})

it('forgets the last answer on returning to the status screen', () => {
  expect(
    leaveReducer(
      { armed: true, left: true, target: null },
      { kind: LeaveAction.Route, onStatus: true, copying: true }
    )
  ).toEqual(armed)
})

it('closes the question when the work it asks about stops', () => {
  // The dialog says a copy or a preview is still running, and it covers the very
  // report it exists to protect. Once nothing is running there is nothing to ask.
  const asking = { armed: true, left: false, target: '/review' }
  expect(
    leaveReducer(asking, {
      kind: LeaveAction.Route,
      onStatus: false,
      copying: false
    })
  ).toEqual(idle)
  expect(
    leaveReducer(asking, {
      kind: LeaveAction.Route,
      onStatus: true,
      copying: false
    })
  ).toEqual(idle)
})

it('keeps the question while the work it asks about runs on', () => {
  expect(
    leaveReducer(
      { armed: true, left: false, target: '/review' },
      { kind: LeaveAction.Route, onStatus: true, copying: true }
    )
  ).toEqual({ armed: true, left: false, target: '/review' })
})

it('opens the question with where the person was going', () => {
  expect(
    leaveReducer(armed, { kind: LeaveAction.Attempt, target: '/review' })
  ).toEqual({ armed: true, left: false, target: '/review' })
})

it('keeps the destination a question was opened for', () => {
  expect(
    leaveReducer(
      { armed: true, left: false, target: '/review' },
      { kind: LeaveAction.Attempt, target: '/saved-imports' }
    )
  ).toEqual({ armed: true, left: false, target: '/review' })
})

it('closes the question and keeps the door held when the person stays', () => {
  expect(
    leaveReducer(
      { armed: true, left: false, target: '/review' },
      { kind: LeaveAction.Stay }
    )
  ).toEqual(armed)
})

it('opens the door for the rest of this transfer when the person leaves', () => {
  expect(
    leaveReducer(
      { armed: true, left: false, target: '/review' },
      { kind: LeaveAction.Leave }
    )
  ).toEqual({ armed: true, left: true, target: null })
})
