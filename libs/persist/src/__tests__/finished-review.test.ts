import { afterEach, expect, it } from 'vitest'
import {
  ExecutionStatus,
  ItemState,
  type TransferCheckpoint,
  NOT_COMMITTED,
  OUTCOME
} from '@sozos/contracts'
import type { Storage, StorageValue } from 'unstorage'
import { checkpoint } from './fixtures'
import { isFinishedReview } from '../finished-review'
import { createTransferStorage } from '../storage'

const stores: Storage[] = []
afterEach(async () => {
  await Promise.all(stores.splice(0).map((s) => s.dispose()))
})

async function marked(
  cp: TransferCheckpoint,
  marker: StorageValue = { version: 1, jobId: cp.jobId }
) {
  const storage = await createTransferStorage('test')
  stores.push(storage)
  await storage.setItem(`review-finished:${cp.jobId}`, marker)
  return isFinishedReview(storage, cp)
}

const base = checkpoint()
const reviewed = base.plan.items[0]!
const committed: TransferCheckpoint = checkpoint({
  status: ExecutionStatus.Completed,
  plan: {
    ...base.plan,
    items: [
      {
        ...reviewed,
        state: ItemState.Completed,
        retryCount: 1,
        objectId: 'object',
        outcome: { kind: OUTCOME.committed }
      }
    ]
  }
})

it('counts a finished review whose every file landed or was left alone', async () => {
  expect(await marked(committed)).toBe(true)
  const skipped = checkpoint({
    plan: {
      ...base.plan,
      items: [
        {
          ...reviewed,
          state: ItemState.Skipped,
          retryCount: 0,
          outcome: {
            kind: OUTCOME.knownNotCommitted,
            reason: NOT_COMMITTED.collisionSkipped
          }
        }
      ]
    }
  })
  expect(await marked(skipped)).toBe(true)
})

it('counts a review whose every file the source would not open', async () => {
  const refused = checkpoint({
    status: ExecutionStatus.Completed,
    plan: {
      ...base.plan,
      items: [
        {
          ...reviewed,
          state: ItemState.Skipped,
          retryCount: 0,
          outcome: {
            kind: OUTCOME.knownNotCommitted,
            reason: NOT_COMMITTED.sourceReadFailed
          },
          error: 'The source would not read this file'
        }
      ]
    }
  })
  expect(await marked(refused)).toBe(true)
  // One file still waiting means the review is not finished, whatever the rest did.
  const waiting = structuredClone(refused)
  waiting.plan.items.push({ ...reviewed, id: 'waiting' })
  expect(await marked(waiting)).toBe(false)
  // A source-read failure that claims an attempt contradicts itself: an attempt means
  // a run asked for the bytes, and this file was never opened.
  const attempted = structuredClone(refused)
  attempted.plan.items[0] = {
    ...attempted.plan.items[0]!,
    attemptId: 'attempt'
  }
  expect(await marked(attempted)).toBe(false)
})

it('does not count a marker the plan underneath it no longer describes', async () => {
  expect(await marked(committed, null)).toBe(false)
  expect(await marked(committed, { version: 1, jobId: 'other' })).toBe(false)
  expect(await marked(committed, { version: 2, jobId: committed.jobId })).toBe(
    false
  )
  expect(
    await marked(committed, { version: 1, jobId: committed.jobId, extra: 1 })
  ).toBe(false)
  // An item skipped for a reason that leaves it open — interrupted work, or a
  // destination that refused — is not a settled review.
  const skipped = structuredClone(committed)
  skipped.plan.items[0] = {
    ...skipped.plan.items[0]!,
    state: ItemState.Skipped,
    outcome: {
      kind: OUTCOME.knownNotCommitted,
      reason: NOT_COMMITTED.interrupted
    }
  }
  expect(await marked(skipped)).toBe(false)
  // A collision skip that also claims an attempt is contradictory: something was
  // tried and nothing happened, so the marker does not describe it.
  const attempted = structuredClone(committed)
  attempted.plan.items[0] = {
    ...attempted.plan.items[0]!,
    state: ItemState.Skipped,
    attemptId: 'attempt',
    outcome: {
      kind: OUTCOME.knownNotCommitted,
      reason: NOT_COMMITTED.collisionSkipped
    }
  }
  expect(await marked(attempted)).toBe(false)
})
