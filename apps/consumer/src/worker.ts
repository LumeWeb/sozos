/**
 * The app's own worker, answered against a mock run this page owns.
 *
 * `BrowserSiaTransport` builds a worker from `libs/sia-worker`, whose RPC shape and
 * approval state are the app's. This file keeps that API and swaps the account
 * behind it: the connection and its approval are the mock run's, and the session
 * is built by the same function the shipped worker uses, over the packed session
 * the run answers for the credential registration minted.
 */
import { expose } from 'comlink'
import { installWorkerForwarder } from '@sozos/diagnostics/worker'
import {
  createMockAuth,
  createMockPackedSdk,
  type MockConnection,
  type MockCredential
} from '@lumeweb/sia-testing/client'
import {
  createSiaPackedWriter,
  createWorkerApi
} from '@sozos/sia-worker/testing'

/**
 * What one session may consume. The harness copies five bytes into one object, and
 * the run's whole budget is sixteen megabytes and eight objects: a session asks for
 * a slice of that, so the run still has room to answer a second one.
 */
const PACKED_LIMITS = { maxBytes: 64 * 1024, maxObjects: 4 }

export interface WorkerBinding {
  /** The registration connection the run minted, with its credential. */
  registration: MockConnection
  credential: MockCredential
  owner: MockConnection & { readonly credential: MockCredential }
  phrase: string
}

self.addEventListener(
  'message',
  function bind(event: MessageEvent<{ kind: string; binding: WorkerBinding }>) {
    if (event.data?.kind !== 'sozos-consumer-binding') return
    self.removeEventListener('message', bind)
    const config = event.data.binding
    const auth = createMockAuth(config.registration, config.credential)
    // The harness worker logs through the same channel the shipped one does, so a
    // harness run exercises the forwarding rather than only the main thread.
    installWorkerForwarder()
    expose(
      createWorkerApi({
        initialize: async () => {},
        generateRecoveryPhrase: () => config.phrase,
        builder: (endpoint, app) => {
          let request: Awaited<ReturnType<typeof auth.requestConnection>>
          return {
            async requestConnection() {
              request = await auth.requestConnection({
                ...app,
                id: Array.from(app.id, (b) =>
                  b.toString(16).padStart(2, '0')
                ).join('')
              })
              // The address the mock minted, announced to the page: the harness
              // approves this address rather than reading a window back.
              self.postMessage({
                kind: 'sozos-approval',
                url: request.responseUrl
              })
            },
            responseUrl: () => request.responseUrl,
            waitForApproval: () => auth.waitForApproval(request),
            async register(phrase) {
              const credential = await auth.register(request, phrase)
              // Registration mints the owner's credential, not the one this
              // connection was opened with: the two are different grants.
              if (credential.keyHex !== config.owner.credential.keyHex)
                throw new Error('Wrong synthetic account')
              // The run answers the SDK surface for that credential, and the
              // shipped builder turns it into a session.
              const sdk = createMockPackedSdk(config.owner, credential, {
                ...PACKED_LIMITS,
                platform: 'browser'
              })
              // The synthetic account answers an object read as a read-only view
              // and pins nothing, so this session is handed the authorities it has
              // and keeps no reference capability; the members it returns are the
              // ones the shipped session keeps.
              const writer = await createSiaPackedWriter(
                {
                  account: () => sdk.account(),
                  appKey: () => sdk.appKey(),
                  uploadPacked: (options) => sdk.uploadPacked(options),
                  updateObjectMetadata: (object) =>
                    sdk.updateObjectMetadata(object),
                  pinObject: (object) => sdk.pinObject(object),
                  objectEventSummaries: (cursor, limit) =>
                    sdk.objectEventSummaries(cursor, limit),
                  deleteObject: (id) => sdk.deleteObject(id)
                },
                endpoint,
                app
              )
              return {
                describe: writer.describe,
                ...(writer.inspectExisting
                  ? { inspectExisting: writer.inspectExisting }
                  : {}),
                ...(writer.deleteObject
                  ? { deleteObject: writer.deleteObject }
                  : {}),
                writePacked: writer.writePacked,
                writeGroup: writer.writeGroup,
                async dispose() {
                  try {
                    writer.dispose()
                  } finally {
                    // Awaited: a close that fails is the caller's to see, and the
                    // session is not retired until it has finished.
                    await sdk.close()
                  }
                }
              }
            },
            reconnect: async () => {
              // TODO(2027-06-01): reconnect needs a session whose app key outlives
              // the page, and the run keeps no persisted app-key authority to build
              // one from. Until it does, this refuses instead of answering a
              // session for a key it cannot export.
              throw new Error('No persisted app-key authority')
            }
          }
        }
      })
    )
  }
)
