import { expect, it } from 'vitest'
import { ExecutionStatus } from '@sozos/contracts'
import { openRun } from '../mock'
import { prepareJob } from '../job'

/**
 * A signal that was already aborted when the review was asked for.
 *
 * Cancelling is wired to the signal's event, and an event that has already happened
 * fires nothing: without asking `aborted` first, the review would be prepared and
 * the run connected for somebody who has already left.
 */
it('makes no review for a signal that was already aborted', async () => {
  const run = await openRun()
  try {
    await expect(
      prepareJob(run, { signal: AbortSignal.abort() })
    ).rejects.toThrow(/abandoned/)
  } finally {
    await run.close()
  }
})

/**
 * A reviewed job is executed once.
 *
 * The page disables its button when the stage moves on, but that is React state:
 * the refusal a caller depends on lives here, and it is the only thing standing
 * between a retry and a second copy of the same plan.
 */
it('refuses to execute a reviewed job twice', async () => {
  const run = await openRun()
  try {
    const job = await prepareJob(run)
    try {
      const first = await job.execute()
      expect(first.status).toBe(ExecutionStatus.Completed)
      await expect(job.execute()).rejects.toThrow(/already executed/i)
    } finally {
      await job.close()
    }
  } finally {
    await run.close()
  }
})
