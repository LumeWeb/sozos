/**
 * What a reopened store still knows about a write that failed after landing.
 *
 * Failed, unretryable and acknowledged have to survive together: drop the state
 * and the next attempt retries a write that may already have landed, drop the
 * acknowledgement and it forgets that one did.
 */
import { ExecutionStatus, ItemState, OUTCOME } from '@sozos/contracts'
import {
  createTransferStorage,
  readStoredCheckpoint,
  writeStoredCheckpoint
} from '@sozos/persist'
import { bytePlanFixture } from '@sozos/transfer/testing'
import { expect, it } from 'vitest'

it('keeps a failed, acknowledged write through a reopened store', async () => {
  const plan = bytePlanFixture({
    item: {
      state: ItemState.Failed,
      retryable: false,
      attemptId: 'attempt-0',
      acknowledgedObjectIds: ['known-object'],
      // The write was attempted and its landing is unknown, which is what makes
      // the acknowledgement the only evidence left.
      outcome: { kind: OUTCOME.unknown }
    }
  })
  const writing = await createTransferStorage('browser')
  await writeStoredCheckpoint(writing, {
    status: ExecutionStatus.Paused,
    plan,
    writePlan: true,
    // The writer stores the items it is told changed; the plan record alone says
    // only what was planned.
    dirty: [0]
  })

  // A second store is what a new connection finds: the driver reads IndexedDB,
  // not anything the writing side kept in memory.
  const reading = await createTransferStorage('browser')
  const stored = await readStoredCheckpoint(reading, plan.id)
  expect(stored?.status).toBe(ExecutionStatus.Paused)
  expect(stored?.plan.items[0]).toMatchObject({
    state: ItemState.Failed,
    retryable: false,
    acknowledgedObjectIds: ['known-object'],
    attemptId: 'attempt-0',
    outcome: { kind: OUTCOME.unknown }
  })
})
