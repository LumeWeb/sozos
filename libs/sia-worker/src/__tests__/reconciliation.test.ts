import { expect, it, vi } from 'vitest'
import { PhraseValidation } from '@lumeweb/sia-app-access'
import { createBoundAccessSession } from '../binding'
import { createWorkerApi } from '../runtime'

const app = (n: number) => ({
  id: new Uint8Array(32).fill(n),
  name: `Account ${n}`,
  description: 'Controlled native ownership',
  serviceUrl: 'https://app.invalid'
})
const noPayload = () => {
  throw new Error('No payload operation is allowed in a reference copy')
}

it('keeps both library-owned SDKs and source objects alive through a destination reference pin during retirement', async () => {
  const events: string[] = []
  let entered!: () => void
  let release!: () => void
  const pinning = new Promise<void>((resolve) => {
    entered = resolve
  })
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const keyFree = vi.fn()
  const api = createWorkerApi({
    initialize: async () => {},
    adapter: {
      generateRecoveryPhrase: async () => 'controlled',
      validateRecoveryPhrase: async () => PhraseValidation.Valid,
      begin: async () => {
        throw new Error('No authorization in this fixture')
      },
      async reconnect(scope, application) {
        const source = application.appId === '01'.repeat(32)
        const sdk = {
          account: async () => ({
            accountKey: 'account',
            app: { id: application.appId },
            maxPinnedData: 0n,
            pinnedData: 0n,
            remainingStorage: 0n
          }),
          appKey: () => ({
            publicKey: () => `credential-${application.appId}`,
            free: keyFree
          }),
          async object(id: string) {
            if (!source) throw new Error('Resolved through wrong account')
            let metadata = Uint8Array.of(0, 255)
            return {
              id: () => id,
              size: () => 0,
              metadata: () => metadata.slice(),
              updateMetadata(bytes: Uint8Array) {
                metadata = bytes.slice()
              },
              free() {
                events.push('source-object-free')
              }
            }
          },
          uploadPacked: noPayload,
          updateObjectMetadata: noPayload,
          async pinObject(object: { metadata(): Uint8Array }) {
            if (source) throw new Error('Pinned through wrong account')
            entered()
            await gate
            expect([...object.metadata()]).toEqual([0, 255])
            events.push('pin-ack')
          }
        }
        return createBoundAccessSession<Awaited<ReturnType<typeof sdk.object>>>(
          {
            value: sdk,
            exportAppKey: () => new Uint8Array(32).fill(7),
            dispose() {
              events.push(source ? 'source-sdk-free' : 'destination-sdk-free')
            }
          },
          scope.indexerUrl,
          source ? app(1) : app(2)
        )
      }
    }
  })
  const source = (
    await api.reconnect(
      'https://deployment.invalid',
      app(1),
      new Uint8Array(32)
    )
  ).id
  const destination = (
    await api.reconnect(
      'https://deployment.invalid',
      app(2),
      new Uint8Array(32)
    )
  ).id
  const bindings = {
    source: await api.describe(source),
    destination: await api.describe(destination)
  }
  const descriptor = await api.inspectReference(
    source,
    destination,
    'native-object'
  )
  const copying = api.copyReference(source, destination, bindings, descriptor, {
    conflict: 'allow-native-upsert',
    metadata: { kind: 'preserve' }
  })
  await pinning
  const closing = api.retire()
  try {
    // The inspection freed its own handle, and the object the pin is holding stays
    // alive until the pin answers.
    expect(events).toEqual(['source-object-free'])
    expect(keyFree).toHaveBeenCalled()
    await expect(api.describe(source)).rejects.toThrow('retir')
  } finally {
    release()
  }
  await expect(copying).resolves.toEqual({
    success: true,
    objectId: 'native-object'
  })
  await closing
  await api.retire()
  expect(events.filter((e) => e === 'source-object-free')).toHaveLength(2)
  expect(events.filter((e) => e === 'source-sdk-free')).toHaveLength(1)
  expect(events.filter((e) => e === 'destination-sdk-free')).toHaveLength(1)
  expect(events.indexOf('source-sdk-free')).toBeGreaterThan(
    events.lastIndexOf('source-object-free')
  )
  expect(events.indexOf('destination-sdk-free')).toBeGreaterThan(
    events.indexOf('pin-ack')
  )
})

it.each([false, true])(
  'retires an unreturned SDK when binding verification fails; cleanup also fails: %s',
  async (failCleanup) => {
    const primary = new Error('controlled binding observation failure')
    const cleanup = new Error('controlled native SDK free failure')
    const dispose = vi.fn(() => {
      if (failCleanup) throw cleanup
    })
    const acquired = createBoundAccessSession(
      {
        value: {
          account: async () => {
            throw primary
          },
          appKey: () => ({ publicKey: () => 'unused' }),
          uploadPacked: noPayload,
          updateObjectMetadata: noPayload,
          pinObject: noPayload
        },
        exportAppKey: () => new Uint8Array(32),
        dispose
      },
      'https://deployment.invalid',
      app(1)
    )
    if (failCleanup)
      await expect(acquired).rejects.toMatchObject({
        errors: [primary, cleanup],
        cause: primary
      })
    else await expect(acquired).rejects.toBe(primary)
    expect(dispose).toHaveBeenCalledOnce()
  }
)
