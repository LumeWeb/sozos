/** Compatibility for native-shaped synthetic fixtures, injected BELOW real access/session controllers.
 * Production uses createSiaAdapter; account authorization stays with the real controllers.
 */
import { PhraseValidation, type AccessSession } from '@lumeweb/sia-app-access'
import { createWorkerApi as createRuntime } from '../../runtime'
import type { AppMetadata } from '@sozos/contracts'
import type { RegistrationOptions } from '../..'
import type { ReferenceObject, WorkerSession } from '../../reference'

export interface WorkerBuilder<
  Object extends ReferenceObject = ReferenceObject
> {
  requestConnection(): Promise<void>
  responseUrl(): string
  waitForApproval(): Promise<void>
  matchesExistingAppKey?(phrase: string): Promise<boolean>
  register(
    phrase: string,
    options?: RegistrationOptions
  ): Promise<WorkerSession<Object>>
  reconnect(key: Uint8Array): Promise<WorkerSession<Object>>
}
export function createWorkerApi<
  Object extends ReferenceObject = ReferenceObject
>(factory: {
  initialize(): Promise<void>
  generateRecoveryPhrase(): string
  builder(endpoint: string, app: AppMetadata): WorkerBuilder<Object>
}) {
  function resource(
    value: WorkerSession<Object>
  ): AccessSession<WorkerSession<Object>> {
    return {
      value,
      exportAppKey: () => new Uint8Array(32).fill(7),
      dispose: () => {
        // Returned, not dropped: a session's own retirement may finish asynchronously
        // and its failure is the caller's to see.
        const owned = value as WorkerSession<Object> & {
          dispose?(): void | Promise<void>
        }
        return owned.dispose?.()
      }
    }
  }
  function builder(
    scope: { indexerUrl: string },
    app: {
      appId: string
      name: string
      description: string
      serviceUrl: string
      callbackUrl?: string
      logoUrl?: string
    }
  ) {
    const url = new URL(scope.indexerUrl)
    return factory.builder(url.pathname === '/' ? url.origin : url.href, {
      id: Uint8Array.from(app.appId.match(/../g) ?? [], (b) => parseInt(b, 16)),
      name: app.name,
      description: app.description,
      serviceUrl: app.serviceUrl,
      ...(app.callbackUrl === undefined
        ? {}
        : { callbackUrl: app.callbackUrl }),
      ...(app.logoUrl === undefined ? {} : { logoUrl: app.logoUrl })
    })
  }
  return createRuntime({
    initialize: factory.initialize,
    adapter: {
      generateRecoveryPhrase: async () => factory.generateRecoveryPhrase(),
      validateRecoveryPhrase: async () => PhraseValidation.Valid,
      async begin(scope, app) {
        const selected = builder(scope, app)
        let existing = false
        await selected.requestConnection()
        return {
          approvalUrl: selected.responseUrl(),
          waitForApproval: () => selected.waitForApproval(),
          matchesExistingAppKey: async (phrase) => {
            existing = true
            return selected.matchesExistingAppKey
              ? selected.matchesExistingAppKey(phrase)
              : true
          },
          register: async (phrase) =>
            resource(
              await selected.register(
                phrase,
                existing ? { existingOnly: true } : undefined
              )
            ),
          dispose() {}
        }
      },
      reconnect: async (scope, app, key) =>
        resource(await builder(scope, app).reconnect(key))
    }
  })
}
