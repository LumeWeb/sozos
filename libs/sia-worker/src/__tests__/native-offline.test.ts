import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import {
  AccessOutcome,
  createMemoryCredentialStore,
  createSiaAccess,
  type SiaAccessAdapter
} from '@lumeweb/sia-app-access'
import { createSiaAdapter } from '@lumeweb/sia-app-access/sia'
import { AppKey, PinnedObject } from '@siafoundation/sia-storage/wasm'
import { validateProductionPhrase } from './test-utils/native'

const adapter = createSiaAdapter()
const network = vi.fn(() =>
  Promise.reject(new Error('Network is forbidden in offline SDK checks'))
)
beforeAll(async () => {
  vi.stubGlobal('fetch', network)
  const metadata = JSON.parse(
    await readFile(
      new URL(
        '../package.json',
        import.meta.resolve('@siafoundation/sia-storage/wasm')
      ),
      'utf8'
    )
  ) as { version: string }
  expect(metadata.version).toBe('0.2.0')
  await adapter.validateRecoveryPhrase('')
})
afterAll(() => {
  vi.unstubAllGlobals()
})

it('generates and validates a phrase through the installed SDK 0.2.0 adapter without network', async () => {
  const phrase = await adapter.generateRecoveryPhrase()
  expect(phrase.split(' ')).toHaveLength(12)
  expect(await validateProductionPhrase(phrase)).toBe(true)
  expect(await validateProductionPhrase('not a recovery phrase')).toBe(false)
  expect(network).not.toHaveBeenCalled()
})

it('round-trips opaque metadata through actual WASM sealing without a remote account', () => {
  const key = new AppKey(new Uint8Array(32).fill(7))
  const wrong = new AppKey(new Uint8Array(32).fill(8))
  const object = new PinnedObject()
  const metadata = Uint8Array.of(0, 255, 128, 13, 10)
  let opened: PinnedObject | undefined
  try {
    object.updateMetadata(metadata)
    const sealed = object.seal(key)
    opened = PinnedObject.open(key, sealed)
    expect([...opened.metadata()]).toEqual([0, 255, 128, 13, 10])
    expect(opened.id()).toBe(object.id())
    expect(opened.size()).toBe(0)
    expect(() => PinnedObject.open(wrong, sealed)).toThrow()
    expect(network).not.toHaveBeenCalled()
  } finally {
    opened?.free()
    object.free()
    wrong.free()
    key.free()
  }
})

it('opens independent mutable WASM objects and reseals opaque metadata under another key offline', () => {
  const sourceKey = new AppKey(new Uint8Array(32).fill(10))
  const destinationKey = new AppKey(new Uint8Array(32).fill(11))
  const original = new PinnedObject()
  let first: PinnedObject | undefined
  let second: PinnedObject | undefined
  let received: PinnedObject | undefined
  try {
    original.updateMetadata(Uint8Array.of(0, 255, 19))
    const sealed = original.seal(sourceKey)
    first = PinnedObject.open(sourceKey, sealed)
    second = PinnedObject.open(sourceKey, sealed)
    first.updateMetadata(Uint8Array.of(0, 222))
    expect([...original.metadata()]).toEqual([0, 255, 19])
    expect([...second.metadata()]).toEqual([0, 255, 19])
    const resealed = first.seal(destinationKey)
    received = PinnedObject.open(destinationKey, resealed)
    expect([...received.metadata()]).toEqual([0, 222])
    expect(received.id()).toBe(original.id())
    expect(received.size()).toBe(0)
    expect(() => PinnedObject.open(sourceKey, resealed)).toThrow()
    first.free()
    first = undefined
    expect([...second.metadata()]).toEqual([0, 255, 19])
    expect(second.id()).toBe(original.id())
    expect(network).not.toHaveBeenCalled()
  } finally {
    received?.free()
    second?.free()
    first?.free()
    original.free()
    destinationKey.free()
    sourceKey.free()
  }
})

it('retains an actual WASM key through a controller borrow before native disposal', async () => {
  type KeyView = Pick<AppKey, 'export' | 'publicKey'>
  const disposed = vi.fn()
  const credentials = createMemoryCredentialStore()
  const scope = {
    appId: '01'.repeat(32),
    indexerUrl: 'https://example.invalid/'
  }
  await credentials.write(scope, new Uint8Array(32).fill(9))
  const keyAdapter: SiaAccessAdapter<KeyView> = {
    generateRecoveryPhrase: () => adapter.generateRecoveryPhrase(),
    validateRecoveryPhrase: (phrase) => adapter.validateRecoveryPhrase(phrase),
    begin: async () => {
      throw new Error('Account authorization is forbidden in this fixture')
    },
    reconnect: async (_scope, _app, seed) => {
      const key = new AppKey(seed)
      return {
        value: key,
        exportAppKey: () => key.export(),
        dispose() {
          key.free()
          disposed()
        }
      }
    }
  }
  const access = createSiaAccess({
    adapter: keyAdapter,
    credentials,
    indexerUrl: scope.indexerUrl,
    application: {
      appId: scope.appId,
      name: 'Offline resource',
      description: 'WASM ownership',
      serviceUrl: 'https://app.example.invalid'
    }
  })
  let entered!: () => void
  let release!: () => void
  const borrowing = new Promise<void>((resolve) => {
    entered = resolve
  })
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let closing: Promise<void> | undefined
  let work: Promise<void> | undefined
  try {
    expect((await access.reconnect()).kind).toBe(AccessOutcome.Ready)
    work = access.withSession(async (key) => {
      entered()
      await gate
      expect([...key.export()]).toEqual(Array(32).fill(9))
      expect(key.publicKey()).toMatch(/^ed25519:[0-9a-f]{64}$/)
    })
    await borrowing
    closing = access.dispose()
    expect(disposed).not.toHaveBeenCalled()
    await expect(access.withSession(() => 'forbidden')).rejects.toThrow()
  } finally {
    release()
    await work
    await (closing ?? access.dispose())
    await credentials.clear()
  }
  await access.dispose()
  expect(disposed).toHaveBeenCalledOnce()
  expect(network).not.toHaveBeenCalled()
})
