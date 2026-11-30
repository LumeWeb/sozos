/**
 * The controlled storage service this harness talks to.
 *
 * The transport, the worker it owns, the coordinator and the writer are the
 * packages'. What is controlled is the account behind them: a mock run this page
 * starts, answered in-page — the worker talks to it over the connection the run
 * minted, and no request leaves this page.
 */
import { createMockSia } from '@lumeweb/sia-testing/mock'
import { createMockHandlers } from '@lumeweb/sia-testing/msw'
import type {
  MockConnection,
  MockCredential
} from '@lumeweb/sia-testing/client'
import { SiaStorageWriter } from '@sozos/sia-storage'
import { setupWorker, type SetupWorker } from 'msw/browser'

/** The address the worker is pointed at; the run answers it. */
export const MOCK_ENDPOINT = 'https://sia.mock'

/**
 * The app the build ships, with its id written as hex: the worker asks the service
 * for that app, and the run compares the two ids.
 */
export const fixtureApp = (() => {
  const meta = new SiaStorageWriter().getAppMeta()
  return {
    ...meta,
    id: Array.from(meta.id, (byte) => byte.toString(16).padStart(2, '0')).join(
      ''
    )
  }
})()

export const mock = createMockSia()

export interface OpenRun {
  /** The connection the worker registers against, and the credential it holds. */
  registration: MockConnection & { readonly credential: MockCredential }
  /** The owner connection the session reads and writes through. */
  owner: MockConnection & { readonly credential: MockCredential }
  /** Approve the address the worker minted, the way the provider's page would. */
  approve: (url: string) => Promise<void>
  /** The words a new access is registered with. */
  phrase: string
  /** What the service holds, read by an outside reader. */
  readObjects: () => Promise<
    { id: string; metadata: Uint8Array; size: number }[]
  >
  close: () => Promise<void>
}

let worker: SetupWorker | undefined

/**
 * A page answers to one service-worker client, so runs share it. MSW replaces the
 * whole runtime list when handlers are reset, so the runs that are still open are
 * the list: a run that closes withdraws its own handlers and no one else's.
 */
type Endpoint = ReturnType<typeof createMockHandlers>
const endpoints = new Set<Endpoint>()

/** MSW, once per page: a page answers to one service-worker client. */
export async function startMock(): Promise<SetupWorker> {
  worker ??= setupWorker()
  await worker.start({ quiet: true, onUnhandledRequest: 'bypass' })
  return worker
}

/** One run: it holds the account, its objects and its approvals. */
export async function openRun(): Promise<OpenRun> {
  // The run answers over MSW, so the page has to be listening before the first
  // request: a worker's own fetch is served by the same client as the page's.
  const pageWorker = await startMock()
  let release!: () => void
  let markStarted!: () => void
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  let opened!: OpenRun
  const finished = mock.run({ app: fixtureApp }, async (run) => {
    const endpoint = createMockHandlers(mock, { baseUrl: `${MOCK_ENDPOINT}/` })
    // One endpoint per run, so its handlers are registered with the run and
    // withdrawn with it rather than inherited by the next one.
    pageWorker.use(...endpoint.handlers)
    endpoints.add(endpoint)
    const actor = mock.actor('consumer harness')
    const registration = endpoint.connection({
      access: run.auth.registrationAccess,
      as: actor
    })
    const owner = endpoint.connection({ access: run.ownerAccess, as: actor })
    opened = {
      registration,
      owner,
      approve: run.auth.approve,
      phrase: run.auth.fixturePhrase,
      async readObjects() {
        const reader = mock.reader({ access: run.ownerAccess, as: actor })
        try {
          const page = await reader.objects({ offset: 0, limit: 50 })
          void page.done
          return page.objects.map((object) => ({
            id: object.id,
            metadata: Uint8Array.from(object.metadata),
            size: object.sizeBytes
          }))
        } finally {
          await reader.close()
        }
      },
      close: async () => {
        release()
        await finished
        endpoints.delete(endpoint)
        pageWorker.resetHandlers(
          ...[...endpoints].flatMap((open) => open.handlers)
        )
        await endpoint.close()
      }
    }
    markStarted()
    await new Promise<void>((done) => {
      release = done
    })
  })
  // Setup can fail before the run is handed over — a handler it cannot register,
  // an access it cannot answer — and a promise that waited only for `started`
  // would wait for a run that never opens.
  await Promise.race([started, finished])
  return opened
}
