import { expect, it } from 'vitest'
import {
  ItemState,
  PlanMechanism,
  Placement,
  SelectionKind,
  type ByteTransferPlan,
  type FileResource,
  type FileTransferItem,
  type ItemOutcome,
  type ObservedDestinationFile,
  OUTCOME,
  NOT_COMMITTED
} from '@sozos/contracts'
import { reviewFacts } from '@/components/steps/review/facts'

/**
 * Every number the review states, from one call.
 *
 * The cases below are the plan shapes a review can actually be in: a fresh plan
 * with nothing at the destination, a fresh plan with conflicts, a saved import
 * half done, a saved import whose files were all skipped, and one with a write
 * nobody can retry. Each is stated as the whole set of counts, since the counts have
 * to agree with each other.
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
): FileTransferItem => ({
  id,
  state,
  retryCount: 0,
  selection: { kind: SelectionKind.File, file: file(id) },
  ...(outcome ? { outcome } : {})
})

const binding = {
  adapter: 'synthetic',
  deployment: 'https://fixture.invalid',
  principal: 'account',
  namespace: 'drive',
  root: 'root'
}

function plan(items: FileTransferItem[]): ByteTransferPlan {
  return {
    id: 'review',
    items,
    totalSize: items.length * 1024,
    itemCount: items.length,
    createdAt: 1,
    updatedAt: 1,
    mechanism: PlanMechanism.Bytes,
    placement: Placement.PreservePath,
    source: binding,
    destination: { ...binding, adapter: 'target' }
  } as unknown as ByteTransferPlan
}

const held = (id: string): ObservedDestinationFile =>
  ({ id: `held-${id}`, path: `/${id}` }) as ObservedDestinationFile

const skipped: ItemOutcome = {
  kind: OUTCOME.knownNotCommitted,
  reason: NOT_COMMITTED.collisionSkipped
}

it('has nothing to say before a plan exists', () => {
  expect(reviewFacts(null, [])).toEqual({
    runnable: [],
    unobstructed: 0,
    collided: 0,
    completed: 0,
    skipped: 0,
    unreadable: 0,
    unreadablePaths: [],
    blocked: 0,
    settled: false
  })
})

it('counts a file the source would not read as settled, and names it', () => {
  const facts = reviewFacts(
    plan([
      item('copy'),
      item('gone', ItemState.Skipped, {
        kind: OUTCOME.knownNotCommitted,
        reason: NOT_COMMITTED.sourceReadFailed
      })
    ]),
    []
  )
  // The file is settled, not blocked: nobody can do anything about it from this
  // screen, and counting it as blocked would disable the press for a review of the
  // one file that can be copied.
  expect(facts.unreadable).toBe(1)
  expect(facts.unreadablePaths).toEqual(['/gone'])
  expect(facts.blocked).toBe(0)
  expect(facts.skipped).toBe(0)
  expect(facts.runnable).toHaveLength(1)
  expect(facts.settled).toBe(false)
})

it('settles a review whose every file the source would not read', () => {
  const facts = reviewFacts(
    plan([
      item('gone', ItemState.Skipped, {
        kind: OUTCOME.knownNotCommitted,
        reason: NOT_COMMITTED.sourceReadFailed
      })
    ]),
    []
  )
  expect(facts.runnable).toHaveLength(0)
  expect(facts.unreadable).toBe(1)
  expect(facts.settled).toBe(true)
})

it('counts a fresh plan as all runnable and nothing settled', () => {
  const facts = reviewFacts(plan([item('a'), item('b')]), [])
  expect(facts.runnable).toHaveLength(2)
  expect(facts.unobstructed).toBe(2)
  expect(facts.collided).toBe(0)
  expect(facts.settled).toBe(false)
})

it('turns a path the destination holds into a conflict', () => {
  const facts = reviewFacts(plan([item('a'), item('b')]), [held('a')])
  expect(facts.collided).toBe(1)
  expect(facts.unobstructed).toBe(1)
})

it('counts what a resume has left, and what already landed', () => {
  const facts = reviewFacts(
    plan([
      item('done', ItemState.Completed, { kind: OUTCOME.committed }),
      item('gone', ItemState.Skipped, skipped),
      item('left')
    ]),
    []
  )
  expect(facts.completed).toBe(1)
  expect(facts.skipped).toBe(1)
  expect(facts.runnable).toHaveLength(1)
  expect(facts.settled).toBe(false)
})

it('calls a review with nothing left to copy settled', () => {
  const facts = reviewFacts(
    plan([
      item('done', ItemState.Completed),
      item('gone', ItemState.Skipped, skipped)
    ]),
    []
  )
  expect(facts.runnable).toHaveLength(0)
  expect(facts.settled).toBe(true)
})

it('does not count an item skipped for another reason as settled work', () => {
  // A skip that leaves the item open — the review has to ask again — is work nobody
  // can start, which is what blocked means.
  const facts = reviewFacts(
    plan([
      item('done', ItemState.Completed),
      item('blocked', ItemState.Skipped, {
        kind: OUTCOME.knownNotCommitted,
        reason: NOT_COMMITTED.freshReviewRequired
      })
    ]),
    []
  )
  expect(facts.skipped).toBe(0)
  expect(facts.blocked).toBe(1)
  expect(facts.settled).toBe(false)
})

it('counts a file a run died on as one that needs checking', () => {
  // A saved plan keeps the item in progress, so nothing can run and nobody can say
  // whether the write landed. It is the same account as a failed write, and
  // counting it is what stops the review leaving its reminder for good.
  const facts = reviewFacts(plan([item('half', ItemState.InProgress)]), [])
  expect(facts.runnable).toHaveLength(0)
  expect(facts.blocked).toBe(1)
  expect(facts.settled).toBe(false)
})

it('counts a failed item nobody can retry as blocked, not as work', () => {
  const facts = reviewFacts(
    plan([item('done', ItemState.Completed), item('lost', ItemState.Failed)]),
    []
  )
  expect(facts.blocked).toBe(1)
  expect(facts.runnable).toHaveLength(0)
  expect(facts.settled).toBe(false)
})
