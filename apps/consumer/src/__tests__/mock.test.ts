import { expect, it } from 'vitest'
import { createMockPackedSdk } from '@lumeweb/sia-testing/client'
import { fixtureApp, openRun } from '../mock'

/**
 * Runs share one service-worker client, because a page answers to one.
 *
 * Cleanup is per run: the run that closes withdraws its own answers, and a run
 * that is still open keeps answering — over the same worker the closed one used.
 */
it('closes one run without withdrawing the answers of another', async () => {
  const closing = await openRun()
  const open = await openRun()
  try {
    await closing.close()
    const sdk = createMockPackedSdk(open.owner, open.owner.credential, {
      maxBytes: 64 * 1024,
      maxObjects: 4,
      platform: 'browser'
    })
    try {
      expect((await sdk.account()).app.id).toBe(fixtureApp.id)
    } finally {
      await sdk.close()
    }
  } finally {
    await open.close()
  }
})
