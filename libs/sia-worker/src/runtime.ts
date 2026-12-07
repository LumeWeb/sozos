/** Job-owned addresses select independent access controllers; libraries own native authorization and borrows. */
import { createProfile } from '@sozos/performance'
import { getLogger } from '@logtape/logtape'
import {
  AccessIntent,
  AccessOutcome,
  AccessPhase,
  RegistrationEffect,
  createMemoryCredentialStore,
  createSiaAccess,
  type AuthorizeResult,
  type SiaAccessAdapter,
  type SiaAccessInteractions
} from '@lumeweb/sia-app-access'
import {
  copyReference,
  describeObject,
  referenceBindings,
  type ReferenceObject,
  type WorkerSession
} from './reference'
import { admissionRejected } from './admission'
export type { ReferenceObject, WorkerSession } from './reference'
import type { AppMetadata, SendingProgress, Span } from '@sozos/contracts'
import type {
  SessionCapabilities,
  SessionHandoff,
  WorkerApi,
  RegistrationOptions
} from './index'
import type { ConnectionId, SessionId } from './addresses'

const log = getLogger(['sozos', 'sia', 'access'])

/** Settled, whatever it settled as. */
function noop(): void {}

/** The host of an endpoint, because the port and path say nothing a report needs. */
function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).host
  } catch {
    return endpoint
  }
}

/**
 * The outcome as an error, recorded where the caller turns it into a sentence.
 *
 * A refusal is the one thing a person cannot reconstruct afterwards: the connection
 * is spent, the panel repeats the same words, and this record is the only place that
 * says which outcome it was and what the provider answered.
 */
function refused(result: {
  readonly kind: AccessOutcome
  readonly failure?: string
  readonly effects?: { readonly registration: RegistrationEffect }
  readonly refusal?: { readonly message: string }
}): Error {
  const error = outcomeError(result)
  log.warning('{outcome}', {
    outcome: error.message,
    kind: result.kind,
    ...(result.failure ? { failure: result.failure } : {}),
    ...(result.effects ? { registration: result.effects.registration } : {})
  })
  return error
}

function outcomeError(result: {
  readonly kind: AccessOutcome
  readonly failure?: string
  readonly effects?: { readonly registration: RegistrationEffect }
  /** The provider's own words, when one answered the request with a refusal. */
  readonly refusal?: { readonly message: string }
}): Error {
  if (result.kind === AccessOutcome.InvalidPhrase)
    return new Error('Invalid recovery phrase')
  if (result.kind === AccessOutcome.PhraseMismatch)
    return new Error(
      'Use the recovery phrase for an existing authorized destination account'
    )
  const sentences = [`Sia access ${result.failure ?? result.kind}`]
  if (result.effects?.registration === RegistrationEffect.Unknown)
    sentences.push('Registration outcome unknown. Do not retry this connection')
  // The provider is the only one that knows why it refused, and the SDK keeps its
  // answer in the message of the error it threw. Repeating it is what makes the
  // refusal something a person can act on.
  if (result.refusal)
    sentences.push(`The provider said: ${result.refusal.message}`)
  return new Error(sentences.join('. '))
}

export function createWorkerApi<
  Object extends ReferenceObject = ReferenceObject
>(factory: {
  initialize(): Promise<void>
  adapter: SiaAccessAdapter<WorkerSession<Object>>
}): WorkerApi {
  type Owned = {
    access: SiaAccessInteractions<WorkerSession<Object>>
    credentials: ReturnType<typeof createMemoryCredentialStore>
    intent: AccessIntent
    authorization?: Promise<AuthorizeResult>
  }
  let initialized: Promise<void> | undefined
  const connections = new Map<ConnectionId, Owned>()
  const sessions = new Map<SessionId, Owned>()
  const owners = new Set<Owned>()
  let busy = false
  let retiring = false
  let active: Promise<void> | undefined
  /** Session work in flight, so retirement waits for every call it admitted. */
  const running = new Set<Promise<unknown>>()
  let retirement: Promise<void> | undefined
  const incomingWrites = new Set<Promise<unknown>>()
  function assertOpen() {
    if (retiring)
      throw admissionRejected('Sia worker is retiring/retired (closed)')
  }
  async function initialize() {
    initialized ??= factory.initialize().catch((error) => {
      initialized = undefined
      throw error
    })
    await initialized
  }
  /**
   * Posts the SDK's shard reports to the main thread.
   *
   * A function cannot cross the RPC boundary: the worker keeps the callback, and the
   * screen listens for plain messages.
   */
  function reportSpans(trace: string, spans: readonly Span[]): void {
    if (!spans.length) return
    try {
      ;(
        globalThis as unknown as { postMessage?: (message: unknown) => void }
      ).postMessage?.({ sozosSpans: spans, sozosTrace: trace })
    } catch {
      /* a tab that is not listening costs nothing */
    }
  }
  function reportSending(progressId: string, progress: SendingProgress): void {
    try {
      ;(
        globalThis as unknown as { postMessage?: (message: unknown) => void }
      ).postMessage?.({ sozosSending: progress, sozosSendingId: progressId })
    } catch {
      /* a tab that is not listening costs nothing */
    }
  }
  /**
   * Options as the writer should see them, with progress attached here.
   *
   * The reports travel as worker messages, and two commits can be in the air at
   * once: the identifier the transport asked with is echoed back so each sink sees
   * its own upload rather than the other one's shards.
   */
  function observed<O extends object | undefined>(options: O): O {
    const { progress: progressId, ...rest } = (options ?? {}) as O & {
      progress?: string
    }
    return {
      ...rest,
      onSending: (progress: SendingProgress) =>
        reportSending(progressId ?? '', progress)
    } as O
  }
  async function own<T>(work: () => Promise<T>): Promise<T> {
    assertOpen()
    if (busy) throw admissionRejected('A Sia operation is already in progress')
    busy = true
    let release!: () => void
    active = new Promise<void>((resolve) => {
      release = resolve
    })
    try {
      return await work()
    } finally {
      busy = false
      active = undefined
      release()
    }
  }
  /**
   * Runs session work without asking the destination to take turns.
   *
   * The SDK keeps each packed upload's slab buffer and limiter to itself, and the
   * access library hands a session out as a lease, so two writes are two uploads.
   * The device's rail count already bounds how many the memory can hold.
   */
  async function admitted<T>(work: () => Promise<T>): Promise<T> {
    assertOpen()
    const started = (async () => work())()
    running.add(started)
    const forget = () => running.delete(started)
    void started.then(forget, forget)
    return started
  }
  function connection(id: ConnectionId) {
    const found = connections.get(id)
    if (!found) throw new Error('Unknown or consumed Sia connection address')
    return found
  }
  function session(id: SessionId) {
    const found = sessions.get(id)
    if (!found) throw new Error('Unknown Sia session address for this worker')
    return found
  }
  function install(
    endpoint: string,
    app: AppMetadata,
    options?: RegistrationOptions
  ): Owned {
    const credentials = createMemoryCredentialStore()
    const access = createSiaAccess({
      adapter: factory.adapter,
      credentials,
      indexerUrl: endpoint,
      application: {
        appId: Array.from(app.id, (b) => b.toString(16).padStart(2, '0')).join(
          ''
        ),
        name: app.name,
        description: app.description,
        serviceUrl: app.serviceUrl,
        ...(app.callbackUrl === undefined
          ? {}
          : { callbackUrl: app.callbackUrl }),
        ...(app.logoUrl === undefined ? {} : { logoUrl: app.logoUrl })
      }
    })
    const owned = {
      access,
      credentials,
      intent: options?.existingOnly
        ? AccessIntent.Existing
        : AccessIntent.Create
    }
    owners.add(owned)
    return owned
  }
  /** What the session behind an account can answer, read from the writer it borrows. */
  function capabilitiesOf(writer: WorkerSession<Object>): SessionCapabilities {
    return {
      writePacked: writer.writePacked !== undefined,
      writeGroup: writer.writeGroup !== undefined,
      inspectExisting: writer.inspectExisting !== undefined,
      deleteObject: writer.deleteObject !== undefined,
      account: writer.account !== undefined
    }
  }
  /**
   * Publishes an account's session with the calls it can answer.
   *
   * Both travel in the answer that created the session: a caller that already holds a
   * saved credential has nothing to retry with, so nothing may fail after the session
   * exists.
   */
  async function publish(owned: Owned): Promise<SessionHandoff> {
    assertOpen()
    const capabilities = await owned.access.withSession(capabilitiesOf)
    assertOpen()
    const id = crypto.randomUUID()
    sessions.set(id, owned)
    return { id, capabilities }
  }
  const api: WorkerApi = {
    initSia: () => own(initialize),
    generateRecoveryPhrase: () =>
      own(async () => {
        await initialize()
        return factory.adapter.generateRecoveryPhrase()
      }),
    connect(endpoint, app, options) {
      const selected = structuredClone(app)
      const intent = { existingOnly: options?.existingOnly === true }
      return own(async () => {
        await initialize()
        assertOpen()
        log.info('connecting to {host}', { host: hostOf(endpoint) })
        const owned = install(endpoint, selected, intent)
        const id = crypto.randomUUID()
        return new Promise((resolve, reject) => {
          const unsubscribe = owned.access.subscribe(() => {
            const state = owned.access.getSnapshot().state
            if (state.phase === AccessPhase.AwaitingApproval) {
              unsubscribe()
              connections.set(id, owned)
              resolve({ connectionId: id, approvalUrl: state.approvalUrl })
            }
          })
          owned.authorization = owned.access.authorize(owned.intent)
          void owned.authorization.then(
            (result) => {
              unsubscribe()
              if (result.kind !== AccessOutcome.Approved)
                reject(refused(result))
            },
            (error: unknown) => {
              unsubscribe()
              reject(error)
            }
          )
        })
      })
    },
    waitForApproval(id) {
      return own(async () => {
        const owned = connection(id)
        const result = await owned.authorization!
        if (result.kind !== AccessOutcome.Approved) {
          connections.delete(id)
          throw refused(result)
        }
        log.info('the destination approved the connection')
      })
    },
    register(id, phrase, options) {
      return own(async () => {
        const owned = connection(id)
        if (options?.existingOnly && owned.intent !== AccessIntent.Existing)
          throw admissionRejected(
            'Existing-only intent must be selected before approval'
          )
        log.info('registering the account')
        const approval = await owned.authorization!
        if (approval.kind !== AccessOutcome.Approved) {
          connections.delete(id)
          throw refused(approval)
        }
        const result = await owned.access.submitRecoveryPhrase(phrase)
        if (result.kind !== AccessOutcome.Ready) {
          // Validation/mismatch happened before native dispatch and may be corrected.
          if (
            result.kind === AccessOutcome.InvalidPhrase ||
            result.kind === AccessOutcome.PhraseMismatch
          )
            throw admissionRejected(refused(result).message)
          connections.delete(id)
          throw refused(result)
        }
        connections.delete(id)
        log.info('Sia access ready')
        return publish(owned)
      })
    },
    async reconnect(endpoint, app, key) {
      if (!(key instanceof Uint8Array) || key.byteLength !== 32)
        throw new TypeError('Reconnection requires a 32-byte app key')
      const bytes = new Uint8Array(key)
      const selected = structuredClone(app)
      try {
        return await own(async () => {
          await initialize()
          assertOpen()
          const owned = install(endpoint, selected)
          await owned.credentials.write(owned.access.getSnapshot().scope, bytes)
          assertOpen()
          const result = await owned.access.reconnect()
          if (result.kind !== AccessOutcome.Ready) throw refused(result)
          log.info('Sia access ready')
          return publish(owned)
        })
      } finally {
        bytes.fill(0)
      }
    },
    describe(id) {
      return admitted(() =>
        session(id).access.withSession((value) => {
          if (!value.describe)
            throw new Error('SDK verified binding unavailable')
          return value.describe()
        })
      )
    },
    account(id) {
      return admitted(() =>
        session(id).access.withSession(async (value) => {
          if (!value.account)
            throw new Error('Sia Storage account usage unavailable')
          return value.account()
        })
      )
    },
    inspectExisting(id, paths) {
      const selected = structuredClone(paths)
      return admitted(() =>
        session(id).access.withSession((value) => {
          if (!value.inspectExisting)
            throw new Error('Sia Storage destination inventory unavailable')
          return value.inspectExisting(selected)
        })
      )
    },
    deleteObject(id, objectId) {
      return admitted(() =>
        session(id).access.withSession((value) => {
          if (!value.deleteObject)
            throw admissionRejected('Sia object deletion unavailable')
          return value.deleteObject(objectId)
        })
      )
    },
    inspectReference(sourceId, destinationId, objectId) {
      return admitted(() =>
        session(sourceId).access.withSession((source) =>
          session(destinationId).access.withSession(async (destination) => {
            await referenceBindings(source, destination)
            const object = await source.reference!.resolve!(objectId)
            try {
              const descriptor = describeObject(object)
              if (descriptor.objectId !== objectId)
                throw new Error(
                  'Resolved Sia object does not match source selector'
                )
              return descriptor
            } finally {
              // A failed release cannot replace the answer this call already has.
              try {
                object.free?.()
              } catch {
                /* The descriptor stands. */
              }
            }
          })
        )
      )
    },
    copyReference(sourceId, destinationId, bindings, descriptor, policy) {
      const reviewed = structuredClone({ bindings, descriptor, policy })
      return admitted(() =>
        session(sourceId).access.withSession((source) =>
          session(destinationId).access.withSession((destination) =>
            copyReference(
              source,
              destination,
              reviewed.bindings,
              reviewed.descriptor,
              reviewed.policy
            )
          )
        )
      )
    },
    writePacked(id, data, metadata, options) {
      // The meter stays inside the worker: a trace means the caller is collecting,
      // and the spans travel back as plain data on the result.
      const measured =
        options.trace === undefined
          ? undefined
          : createProfile({ log: false, publish: false })
      const writing = (async () => {
        let reason: unknown = new Error('Sia write settled before source EOF')
        try {
          const result = await admitted(() =>
            session(id).access.withSession((writer) => {
              if (!writer.writePacked)
                throw admissionRejected(
                  'Sia packed write capability unavailable'
                )
              return writer.writePacked(data, metadata, {
                ...observed(options),
                ...(measured ? { meter: measured } : {})
              })
            })
          )
          if (!result.success) reason = new Error(result.error)
          return result
        } catch (error) {
          reason = error
          throw error
        } finally {
          // The spans of this write are posted whether it returned or failed, so
          // the caller hears the measurement on the same channel as the answer.
          if (measured && options.trace)
            reportSpans(options.trace, measured.spans())
          try {
            if (!data.locked) await data.cancel(reason)
          } catch {
            /* Preserve native outcome. */
          }
        }
      })()
      incomingWrites.add(writing)
      void writing.then(
        () => incomingWrites.delete(writing),
        () => incomingWrites.delete(writing)
      )
      return writing
    },
    writeGroupPacked(id, writes, options) {
      const measured =
        options.trace === undefined
          ? undefined
          : createProfile({ log: false, publish: false })
      const writing = (async () => {
        let reason: unknown = new Error(
          'Sia grouped write settled before every source reached EOF'
        )
        try {
          const results = await admitted(() =>
            session(id).access.withSession((writer) => {
              if (!writer.writeGroup)
                throw admissionRejected(
                  'Sia grouped packed write capability unavailable'
                )
              return writer.writeGroup(writes, {
                ...observed(options),
                ...(measured ? { meter: measured } : {})
              })
            })
          )
          const failure = results.find((result) => !result.success)
          if (failure && !failure.success) reason = new Error(failure.error)
          return results
        } catch (error) {
          reason = error
          throw error
        } finally {
          if (measured && options.trace)
            reportSpans(options.trace, measured.spans())
          // Every received stream is owned here, including those the packer
          // never reached, so an aborted group cannot leave a producer draining.
          for (const write of writes) {
            try {
              // oxlint-disable-next-line no-await-in-loop
              if (!write.data.locked) await write.data.cancel(reason)
            } catch {
              /* Preserve native outcome. */
            }
          }
        }
      })()
      incomingWrites.add(writing)
      void writing.then(
        () => incomingWrites.delete(writing),
        () => incomingWrites.delete(writing)
      )
      return writing
    },
    retire() {
      if (!retirement) {
        retiring = true
        // Dispose every controller now to cancel acquisition, but keep native resources
        // borrowed across the entire admitted operation, including both reference ends.
        const retiringOwners = [...owners].map(async (owned) => {
          try {
            await owned.access.dispose()
          } finally {
            await owned.credentials.clear()
          }
        })
        // A call that fails while retirement is starting is that call's answer, not
        // a cleanup failure: retirement waits for it to settle, and reports only
        // what cleanup itself did.
        const beforeRetiring = [active, ...running]
          .filter(
            (inFlight): inFlight is Promise<unknown> => inFlight !== undefined
          )
          .map((inFlight) => inFlight.then(noop, noop))
        retirement = (async () => {
          const results = await Promise.allSettled([
            ...retiringOwners,
            ...beforeRetiring
          ])
          connections.clear()
          sessions.clear()
          owners.clear()
          const errors = results
            .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
            .map((r) => r.reason)
          if (errors.length === 1) throw errors[0]
          if (errors.length)
            throw new AggregateError(errors, 'Sia sessions cleanup failed')
        })()
      }
      // Even after native retirement, raw RPC can deliver another rejected stream.
      // Repeated retirement joins those currently received cleanup promises too.
      return (async () => {
        const [result] = await Promise.allSettled([retirement])
        while (incomingWrites.size) {
          // oxlint-disable-next-line no-await-in-loop
          await Promise.allSettled(incomingWrites)
        }
        if (result!.status === 'rejected') throw result!.reason
      })()
    }
  }
  return api
}
