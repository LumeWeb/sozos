/** Released SDK 0.2.0 access; addressed controllers borrow bound native capabilities in this worker. */
import { expose } from 'comlink'
import { installWorkerForwarder } from '@sozos/diagnostics/worker'
import { createSiaAdapter } from '@lumeweb/sia-app-access/sia'
import type { SiaAccessAdapter } from '@lumeweb/sia-app-access'
import { createWorkerApi } from './runtime'
import { createBoundAccessSession } from './binding'

const native = createSiaAdapter()
const wrap = async (
  session: NonNullable<Awaited<ReturnType<typeof native.reconnect>>>,
  scope: { indexerUrl: string },
  app: {
    appId: string
    name: string
    description: string
    serviceUrl: string
    callbackUrl?: string
    logoUrl?: string
  }
) =>
  createBoundAccessSession(session, scope.indexerUrl, {
    id: Uint8Array.from(app.appId.match(/../g) ?? [], (b) => parseInt(b, 16)),
    name: app.name,
    description: app.description,
    serviceUrl: app.serviceUrl,
    ...(app.callbackUrl === undefined ? {} : { callbackUrl: app.callbackUrl }),
    ...(app.logoUrl === undefined ? {} : { logoUrl: app.logoUrl })
  })
type Bound = Awaited<ReturnType<typeof wrap>>['value']
const adapter: SiaAccessAdapter<Bound> = {
  generateRecoveryPhrase: () => native.generateRecoveryPhrase(),
  validateRecoveryPhrase: (phrase) => native.validateRecoveryPhrase(phrase),
  async begin(scope, app) {
    const connection = await native.begin(scope, app)
    return {
      approvalUrl: connection.approvalUrl,
      waitForApproval: () => connection.waitForApproval(),
      matchesExistingAppKey: (phrase) =>
        connection.matchesExistingAppKey(phrase),
      register: async (phrase) =>
        wrap(await connection.register(phrase), scope, app),
      dispose: () => connection.dispose()
    }
  },
  async reconnect(scope, app, key) {
    const session = await native.reconnect(scope, app, key)
    return session ? wrap(session, scope, app) : null
  }
}
/**
 * The app sends this worker the categories it wants, on the same channel it sends
 * everything else. Until that arrives nothing is logged, which is the right order:
 * the app has not said what it wants yet.
 */
installWorkerForwarder()

expose(
  createWorkerApi({
    initialize: async () => {
      await native.validateRecoveryPhrase('')
    },
    adapter
  })
)
