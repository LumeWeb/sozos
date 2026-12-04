import { expect, it, vi } from 'vitest'
import { PhraseValidation } from '@lumeweb/sia-app-access'
import {
  createWorkerApi,
  type WorkerSession,
  type ReferenceObject
} from '../runtime'

it('allows source-only and destination-only reference capabilities without dummy byte writers', async () => {
  const binding = (id: string) => ({
    adapter: 'sia-storage',
    deployment: 'https://same.invalid',
    principal: 'account',
    namespace: id,
    root: 'objects',
    applicationId: id,
    credentialPublicId: 'key-' + id
  })
  const object: ReferenceObject = {
    id: () => 'object',
    size: () => 3,
    metadata: () => Uint8Array.of(0, 255),
    updateMetadata() {}
  }
  const resolve = vi.fn(async () => object)
  const pin = vi.fn(async () => {})
  const dispose = vi.fn()
  const api = createWorkerApi({
    initialize: async () => {},
    adapter: {
      generateRecoveryPhrase: async () => 'controlled',
      validateRecoveryPhrase: async () => PhraseValidation.Valid,
      begin: async () => {
        throw new Error('No interactive account in this fixture')
      },
      async reconnect(_scope, app) {
        const value: WorkerSession<ReferenceObject> = {
          describe: async () => binding(app.appId),
          reference: app.appId === '01'.repeat(32) ? { resolve } : { pin }
        }
        return { value, exportAppKey: () => new Uint8Array(32), dispose }
      }
    }
  })
  const app = (n: number) => ({
    id: new Uint8Array(32).fill(n),
    name: 'app',
    description: 'controlled',
    serviceUrl: 'https://app.invalid'
  })
  const admitted = await api.reconnect(
    'https://same.invalid',
    app(1),
    new Uint8Array(32)
  )
  // A reference account is not a byte writer: the session reports what the
  // borrowed writer can answer, so no upload is offered behind it.
  expect(admitted.capabilities).toEqual({
    writePacked: false,
    writeGroup: false,
    inspectExisting: false,
    deleteObject: false,
    account: false
  })
  const source = admitted.id
  const destination = (
    await api.reconnect('https://same.invalid', app(2), new Uint8Array(32))
  ).id
  const bindings = {
    source: await api.describe(source),
    destination: await api.describe(destination)
  }
  const descriptor = await api.inspectReference(source, destination, 'object')
  await expect(
    api.copyReference(source, destination, bindings, descriptor, {
      conflict: 'allow-native-upsert',
      metadata: { kind: 'preserve' }
    })
  ).resolves.toEqual({ success: true, objectId: 'object' })
  expect(resolve).toHaveBeenCalledTimes(2)
  expect(pin).toHaveBeenCalledOnce()
  const cancel = vi.fn()
  await expect(
    api.writePacked(
      source,
      new ReadableStream({ cancel }),
      {
        id: 'x',
        name: 'a',
        type: 'text/plain',
        size: 1 as never,
        directory: '',
        createdAt: 0,
        updatedAt: 0
      },
      { dataShards: 1, parityShards: 1 }
    )
  ).rejects.toThrow('capability unavailable')
  expect(cancel).toHaveBeenCalledOnce()
  await expect(
    api.inspectReference(destination, source, 'object')
  ).rejects.toThrow('capability unavailable')
  await api.retire()
  expect(dispose).toHaveBeenCalledTimes(2)
})
