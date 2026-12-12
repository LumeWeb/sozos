import { expect, it } from 'vitest'
import {
  ItemState,
  SelectionKind,
  type FileResource,
  type ItemOutcome,
  type TransferItem,
  OUTCOME,
  NOT_COMMITTED
} from '@sozos/contracts'
import {
  GROUP_TONE,
  groupState,
  groupStateLabel,
  GroupState
} from '@/components/steps/transfer/run-figures'

/**
 * What a group of files is doing, one case per state.
 *
 * A group is one commit, and these six states cover everything its header can
 * say. Each case states the state and the sentence together: the label is the
 * only thing a person sees, and a state with no sentence leaves a blank column.
 */

const file = (id: string): FileResource => ({
  id,
  name: id,
  path: `/${id}`,
  size: 1024 as FileResource['size'],
  modifiedTime: 1,
  mimeType: 'text/plain',
  parentId: 'root'
})

const item = (
  id: string,
  state = ItemState.Pending,
  outcome?: ItemOutcome
): TransferItem => ({
  id,
  state,
  retryCount: 0,
  selection: { kind: SelectionKind.File, file: file(id) },
  ...(outcome ? { outcome } : {})
})

const idle = { isExecuting: false, sending: false }

it('calls a group confirmed when every file landed', () => {
  const readings = groupState(
    [
      item('a', ItemState.Completed, { kind: OUTCOME.committed }),
      item('b', ItemState.Completed, { kind: OUTCOME.committed })
    ],
    idle
  )
  expect(readings).toEqual({
    state: GroupState.Confirmed,
    files: 2,
    confirmed: 2,
    unknown: 0
  })
  expect(groupStateLabel(readings)).toBe('Confirmed')
  expect(GROUP_TONE[readings.state]).toBe('text-accent-ink')
})

it('counts the files whose write nobody can account for', () => {
  const readings = groupState(
    [
      item('a', ItemState.Failed, { kind: OUTCOME.unknown }),
      item('b', ItemState.Completed, { kind: OUTCOME.committed })
    ],
    idle
  )
  expect(readings.state).toBe(GroupState.Checking)
  expect(groupStateLabel(readings)).toBe('1 needs checking')
})

it('agrees with more than one file needing a look', () => {
  const readings = groupState(
    [
      item('a', ItemState.Failed, { kind: OUTCOME.unknown }),
      item('b', ItemState.Failed, { kind: OUTCOME.unknown })
    ],
    idle
  )
  expect(groupStateLabel(readings)).toBe('2 need checking')
})

it('says a block is on its way only while a write is live', () => {
  const members = [item('a', ItemState.InProgress)]
  expect(groupState(members, { isExecuting: true, sending: true }).state).toBe(
    GroupState.Sending
  )
  expect(groupState(members, { isExecuting: true, sending: false }).state).toBe(
    GroupState.Reading
  )
})

it('says a group that nothing has touched is waiting to start', () => {
  const readings = groupState([item('a'), item('b')], idle)
  expect(readings.state).toBe(GroupState.Waiting)
  expect(groupStateLabel(readings)).toBe('Waiting to start')
})

it('counts what landed when the group is part-way through', () => {
  const readings = groupState(
    [
      item('a', ItemState.Completed, { kind: OUTCOME.committed }),
      item('b', ItemState.Skipped, {
        kind: OUTCOME.knownNotCommitted,
        reason: NOT_COMMITTED.collisionSkipped
      })
    ],
    idle
  )
  expect(readings.state).toBe(GroupState.Partial)
  expect(groupStateLabel(readings)).toBe('1 of 2 confirmed')
  expect(GROUP_TONE[readings.state]).toBe('')
})
