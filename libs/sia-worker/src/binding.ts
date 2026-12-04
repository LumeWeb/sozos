/** SDK account and public-key observations, and native children, stay inside the session the library owns. */
import type { AccessSession } from '@lumeweb/sia-app-access'
import { createPackedAccessSession } from './packed-session'
import {
  createPackedWriter,
  createSiaInventoryScanner,
  siaDisplayedPath
} from '@sozos/sia-storage'
import type { SiaEventSummary, SiaInventoryCursor } from '@sozos/sia-storage'
import type { AccountUsage } from '@sozos/contracts'
import {
  sameBinding,
  validBinding,
  type AppMetadata,
  type EndpointBinding
} from '@sozos/contracts'

import type { PackedSdkPort } from '@sozos/sia-storage'
import type { ReferenceObject } from './reference'

type SiaIdentityPort<
  Object extends { id(): string; updateMetadata(bytes: Uint8Array): void }
> = Omit<PackedSdkPort<Object>, 'account'> & {
  object?(id: string): Promise<Object & ReferenceObject>
  objectEventSummaries?(
    cursor: SiaInventoryCursor | null,
    limit: number
  ): Promise<SiaEventSummary[]>
  deleteObject?(id: string): Promise<void>
  /** Identity and usage come from the same answer, so it is read once. */
  account(): Promise<AccountUsage & { accountKey: string; app: { id: string } }>
  appKey(): { publicKey(): string; free?(): void }
}
export async function createSiaPackedWriter<
  Object extends { id(): string; updateMetadata(bytes: Uint8Array): void }
>(sdk: SiaIdentityPort<Object>, endpoint: string, app: AppMetadata) {
  const url = new URL(endpoint)
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('Unsupported Sia deployment URL')
  const deployment = url.pathname === '/' ? url.origin : url.href
  const applicationId = Array.from(app.id, (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
  const query = async (): Promise<EndpointBinding> => {
    const account = await sdk.account()
    if (account.app.id !== applicationId)
      throw new Error(
        'Sia returned application does not match requested application'
      )
    const key = sdk.appKey()
    let publicId: string
    try {
      publicId = key.publicKey()
    } finally {
      key.free?.()
    }
    const binding = {
      adapter: 'sia-storage',
      deployment,
      principal: account.accountKey,
      namespace: account.app.id,
      root: 'objects',
      applicationId: account.app.id,
      credentialPublicId: publicId
    }
    if (!validBinding(binding))
      throw new Error('Sia account binding is incomplete')
    return binding
  }
  const installed = await query()
  const describe = async () => {
    const current = await query()
    if (!sameBinding(installed, current))
      throw new Error(
        'The connected Sia account changed. Reconnect and review your files again.'
      )
    return current
  }
  const inventory = sdk.objectEventSummaries
    ? createSiaInventoryScanner((cursor, limit) =>
        sdk.objectEventSummaries!(cursor, limit)
      )
    : null
  // An inventory answers from its last scan until something commits, so a write is
  // what makes the next verification read the destination again.
  const writer = createPackedWriter(sdk, {
    onCommitted: () => inventory?.invalidate()
  })
  let disposed = false
  // A destination with no inventory cannot answer a listing at all, so the member is
  // absent rather than present and refusing: a caller reads presence to decide whether
  // the action exists.
  const inspected = inventory
    ? async (paths: readonly string[]) => {
        await describe()
        const displayed = new Map<string, string>()
        for (const path of paths) {
          const normalized = siaDisplayedPath(path)
          const previous = displayed.get(normalized)
          if (previous && previous !== path)
            throw new Error(
              'Two selected files would use the same Sia location. Review them separately.'
            )
          displayed.set(normalized, path)
        }
        const observed = await inventory.refresh(async () => {
          await describe()
        })
        return paths.flatMap((path) => {
          const versions = observed.get(siaDisplayedPath(path)) ?? []
          // The Sia app chooses its visible row by metadata (updatedAt, id),
          // not by the indexer's object ID. Keep that rule in this driver.
          const current = versions.reduce<
            (typeof versions)[number] | undefined
          >(
            (best, version) =>
              !best ||
              version.updatedAt > best.updatedAt ||
              (version.updatedAt === best.updatedAt &&
                version.metadataId > best.metadataId)
                ? version
                : best,
            undefined
          )
          return versions.map((version) => ({
            id: version.objectId,
            path,
            size: version.size,
            ...(version.hash === undefined
              ? {}
              : { contentHash: version.hash }),
            updatedAt: version.updatedAt,
            isCurrent: version.objectId === current?.objectId
          }))
        })
      }
    : undefined
  return {
    describe,
    ...(inspected ? { inspectExisting: inspected } : {}),
    // Read through the same binding check every other session call runs: usage
    // that belonged to an account nobody reviewed is worse than no answer.
    ...(writer.account
      ? {
          account: async () => {
            await describe()
            return writer.account!()
          }
        }
      : {}),
    ...(sdk.deleteObject
      ? {
          deleteObject: async (id: string) => {
            await describe()
            await sdk.deleteObject!(id)
            inventory?.invalidate()
          }
        }
      : {}),
    ...(sdk.object
      ? {
          reference: {
            async resolve(id: string) {
              // The caller frees the handle after its last read: an object carries its
              // slabs, and a session that resolves one per reference call would hold
              // every one of them until it closed.
              return sdk.object!(id)
            },
            pin: (object: Object) => sdk.pinObject(object)
          }
        }
      : {}),
    async writePacked(...args: Parameters<typeof writer.writePacked>) {
      await describe()
      return writer.writePacked(...args)
    },
    async writeGroup(...args: Parameters<typeof writer.writeGroup>) {
      await describe()
      return writer.writeGroup(...args)
    },
    dispose() {
      if (disposed) return
      disposed = true
      const errors: unknown[] = []
      try {
        writer.dispose()
      } catch (error) {
        errors.push(error)
      }
      if (errors.length)
        throw new AggregateError(errors, 'Native bound session cleanup failed')
    }
  }
}

/** If binding verification fails after authorization, retire the acquired SDK. Dropping
 * an unreturned native capability outside the access controller is not allowed.
 */
export async function createBoundAccessSession<
  Object extends { id(): string; updateMetadata(bytes: Uint8Array): void }
>(
  session: AccessSession<SiaIdentityPort<Object>>,
  endpoint: string,
  app: AppMetadata
) {
  let acquired:
    Awaited<ReturnType<typeof createSiaPackedWriter<Object>>> | undefined
  const errors: unknown[] = []
  try {
    acquired = await createSiaPackedWriter(session.value, endpoint, app)
  } catch (error) {
    errors.push(error)
    try {
      session.dispose()
    } catch (cleanup) {
      errors.push(cleanup)
    }
  }
  if (errors.length > 1)
    throw new AggregateError(
      errors,
      'Binding verification and SDK cleanup failed',
      { cause: errors[0] }
    )
  if (errors.length) throw errors[0]
  return createPackedAccessSession(session, acquired!)
}
