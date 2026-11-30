/**
 * The app's worker, with a synthetic account behind it that can re-register.
 *
 * A saved import reconnects an account rather than creating one, so this worker
 * answers `requestConnection`/`register` against a mock run the page owns, and
 * builds the destination port from that run's objects.
 */
import { expose } from 'comlink'
import {
  encodeFileMetadata,
  scanSiaInventory,
  siaDisplayedPath
} from '@sozos/sia-storage/testing'
import {
  createMockAuth,
  createMockApplication,
  createMockReader,
  type MockConnection,
  type MockCredential
} from '@lumeweb/sia-testing/client'
import { bytesFixture, type ApplicationObject } from '@lumeweb/sia-testing/mock'
import {
  messageOf,
  type PackedMetadataDraft,
  type PackedWriteResult
} from '@sozos/contracts'
import { createWorkerApi } from '@sozos/sia-worker/testing'

interface Binding {
  registration: MockConnection
  credential: MockCredential
  owner: MockConnection
  fixturePhrase: string
  mode?: 'create' | 'existing'
  failPreview512?: boolean
}
self.addEventListener(
  'message',
  function bind(event: MessageEvent<{ kind: string; binding: Binding }>) {
    if (event.data?.kind !== 'sozos-resume-binding') return
    self.removeEventListener('message', bind)
    const config = event.data.binding
    const auth = createMockAuth(config.registration, config.credential)
    expose(
      createWorkerApi({
        initialize: async () => {},
        generateRecoveryPhrase: () => {
          if (config.mode !== 'create')
            throw new Error('Resume requires an existing account')
          return config.fixturePhrase
        },
        builder: (_endpoint, app) => {
          let request: Awaited<ReturnType<typeof auth.requestConnection>>
          return {
            async requestConnection() {
              request = await auth.requestConnection({
                ...app,
                id: Array.from(app.id, (b) =>
                  b.toString(16).padStart(2, '0')
                ).join('')
              })
              // The address the mock minted, announced to the page: the app opens
              // its own tab, and the spec approves this address rather than
              // reading a tab back.
              self.postMessage({
                kind: 'sozos-approval',
                url: request.responseUrl
              })
            },
            responseUrl: () => {
              const actual = new URL(request.responseUrl)
              return `https://approval.fixture.invalid${actual.pathname}${actual.search}${actual.hash}`
            },
            waitForApproval: () => auth.waitForApproval(request),
            async register(phrase, options) {
              if (
                config.mode === 'create'
                  ? options?.existingOnly
                  : !options?.existingOnly
              )
                throw new Error(
                  'Registration intent does not match the test account'
                )
              const credential = await auth.register(request, phrase)
              if (credential.keyHex !== config.owner.credential?.keyHex)
                throw new Error('Wrong synthetic account')
              const application = createMockApplication(
                config.owner,
                credential
              )
              const retained: ApplicationObject[] = []
              const bound = {
                // Explicit synthetic identity port, not installed/native evidence.
                describe: async () => ({
                  adapter: 'sia-storage',
                  deployment: 'https://example.invalid',
                  principal: 'synthetic-account',
                  namespace: 'synthetic-app',
                  root: 'objects',
                  applicationId: 'synthetic-app',
                  credentialPublicId: 'synthetic-credential'
                }),
                async inspectExisting(paths: readonly string[]) {
                  const reader = createMockReader(config.owner, credential)
                  try {
                    const page = await reader.objects({ offset: 0, limit: 100 })
                    if (!page.done)
                      throw new Error(
                        'Synthetic destination inventory incomplete'
                      )
                    const observed = await scanSiaInventory(async (cursor) =>
                      cursor
                        ? []
                        : page.objects.map((row) => ({
                            id: row.id,
                            deleted: false,
                            updatedAt: new Date(0),
                            object: { metadata: row.metadata }
                          }))
                    )
                    return paths.flatMap((path) =>
                      (observed.get(siaDisplayedPath(path)) ?? []).map(
                        (version) => ({
                          id: version.objectId,
                          path,
                          size: version.size,
                          contentHash: version.hash,
                          updatedAt: version.updatedAt
                        })
                      )
                    )
                  } finally {
                    await reader.close()
                  }
                },
                async writePacked(
                  data: ReadableStream<Uint8Array>,
                  metadata: PackedMetadataDraft
                ): Promise<PackedWriteResult> {
                  const acknowledgedObjectIds: string[] = []
                  const reader = data.getReader()
                  const chunks: Uint8Array[] = []
                  let size = 0
                  let eof = false
                  try {
                    // A stream has one reader and one position, so chunks
                    // arrive in order and none can be read before its turn.
                    for (;;) {
                      // oxlint-disable-next-line no-await-in-loop
                      const part = await reader.read()
                      if (part.done) {
                        eof = true
                        break
                      }
                      size += part.value.byteLength
                      if (size > 1024 || chunks.length >= 32)
                        throw new Error('Test payload limit exceeded')
                      chunks.push(part.value.slice())
                    }
                    const bytes = new Uint8Array(size)
                    let offset = 0
                    for (const chunk of chunks) {
                      bytes.set(chunk, offset)
                      offset += chunk.length
                    }
                    const contentHash =
                      `sha256:${Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('')}` as const
                    const object = await application.upload({
                      file: await bytesFixture({
                        bytes,
                        name: 'browser-resume'
                      }),
                      metadata: new Uint8Array(
                        encodeFileMetadata({ ...metadata, hash: contentHash })
                      )
                    })
                    retained.push(object)
                    acknowledgedObjectIds.push(object.id)
                    if (
                      config.failPreview512 &&
                      metadata.kind === 'thumb' &&
                      metadata.thumbSize === 512
                    )
                      throw new Error(
                        'Synthetic 512px pin acknowledgement lost'
                      )
                    await application.pin(object)
                    return { success: true, objectId: object.id, contentHash }
                  } catch (error) {
                    return {
                      success: false,
                      retryable: false,
                      error: messageOf(error),
                      acknowledgedObjectIds
                    }
                  } finally {
                    try {
                      if (!eof) await reader.cancel()
                    } finally {
                      reader.releaseLock()
                    }
                  }
                },
                /**
                 * This double commits one object per call; it is not a real packer.
                 * The grouped call exists so the grouped RPC path is exercised end
                 * to end, not so the synthetic destination packs a slab.
                 */
                async writeGroup(
                  writes: readonly {
                    data: ReadableStream<Uint8Array>
                    metadata: PackedMetadataDraft
                  }[]
                ): Promise<readonly PackedWriteResult[]> {
                  const results: PackedWriteResult[] = []
                  // The writes go through one packed session, so their order
                  // is the fixture's order and cannot be run together.
                  for (const write of writes)
                    results.push(
                      // oxlint-disable-next-line no-await-in-loop
                      await bound.writePacked(write.data, write.metadata)
                    )
                  return results
                }
              }
              // The bound port answers every member the worker calls, but its
              // narrow synthetic shape is not the SDK's own interface.
              return bound as never
            },
            reconnect: async () => {
              throw new Error('No persisted app-key authority')
            }
          }
        }
      })
    )
  }
)
