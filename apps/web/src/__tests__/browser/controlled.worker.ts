/**
 * The app's worker, with a synthetic account behind it.
 *
 * `BrowserSiaTransport` builds its worker from `libs/sia-worker`, which owns the
 * RPC shape and the approval state. This file keeps that API and swaps only the
 * account it talks to, so a spec drives the same worker the app runs.
 */
import { expose } from 'comlink'
import { createMockSia } from '@lumeweb/sia-testing/mock'
import { createPackedWriter } from '@sozos/sia-storage'
import { createWorkerApi } from '@sozos/sia-worker/runtime'
import { PhraseValidation } from '@sozos/sia-worker/testing'

const app = {
  id: 'a'.repeat(64),
  name: 'Browser check',
  description: 'Synthetic worker payload',
  serviceUrl: 'https://example.invalid'
}

const mock = createMockSia()
let release!: () => void
const finished = mock.run({ app }, async (run) => {
  const sdk = mock.packedSdk({
    access: run.ownerAccess,
    as: mock.actor('worker'),
    platform: 'browser',
    maxBytes: 1024,
    maxObjects: 8
  })
  try {
    const packed = createPackedWriter(sdk)
    const session = {
      value: packed,
      exportAppKey: () => new Uint8Array(32).fill(7),
      dispose() {}
    }
    const api = createWorkerApi({
      initialize: async () => {},
      adapter: {
        generateRecoveryPhrase: async () => run.auth.fixturePhrase,
        validateRecoveryPhrase: async () => PhraseValidation.Valid,
        begin: async () => ({
          approvalUrl: 'https://example.invalid/approval',
          waitForApproval: async () => {},
          matchesExistingAppKey: async () => true,
          register: async () => session,
          dispose() {}
        }),
        reconnect: async () => session
      }
    })
    expose({
      ...api,
      async retire() {
        // The screen waits on `release`, so it has to be let go even when native
        // retirement fails — otherwise the failure is a timeout, not a rejection.
        try {
          await api.retire()
        } finally {
          release()
        }
        await finished
        await mock.close()
      }
    })
    await new Promise<void>((resolve) => {
      release = resolve
    })
  } finally {
    await sdk.close()
  }
})
void finished.catch((error) => {
  setTimeout(() => {
    throw error
  })
})
