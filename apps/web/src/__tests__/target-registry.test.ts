import { describe, expect, it } from 'vitest'
import type { AppMetadata, FileWriter, SiaPackedWriter } from '@sozos/contracts'
import { createTargetRegistry } from '@/target-registry'

type TargetWriter = FileWriter & {
  getAppMeta(): AppMetadata
  initialize(session: SiaPackedWriter): Promise<void>
}
const app = (id: Uint8Array): AppMetadata => ({
  id,
  name: 'Existing file app',
  description: 'Imports files',
  serviceUrl: 'https://files.example'
})
const writer = (metadata: AppMetadata): TargetWriter => ({
  getAppMeta: () => metadata,
  initialize: async () => {},
  describe: async () => ({
    adapter: 'sia',
    deployment: 'https://provider.example',
    principal: 'person',
    namespace: 'files',
    root: '/',
    applicationId: 'example'
  }),
  writeFile: async (path) => ({ success: true, path })
})
const id = Uint8Array.from({ length: 32 }, (_, n) => n + 1)
const hex = (value: Uint8Array) =>
  Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('')
const plugin = (key: string, identity = app(id)) => ({
  key,
  app: identity,
  access: { existing: true, create: true },
  create: () => writer(identity)
})

describe('registered targets', () => {
  it('rejects missing or malformed declared app identities before offering a target', () => {
    const registry = createTargetRegistry({ broken: hex(id) })
    expect(() =>
      registry.register(plugin('broken', app(new Uint8Array())))
    ).toThrow(/32-byte application ID/)
    expect(() =>
      registry.register({
        ...plugin('broken'),
        app: undefined as unknown as AppMetadata
      })
    ).toThrow(/application ID/)
    expect(registry.list()).toEqual([])
  })

  it('rejects a plausible 32-byte ID that has not been verified for this build key', () => {
    const registry = createTargetRegistry({ existing: hex(id) })
    expect(() =>
      registry.register(
        plugin('existing', app(Uint8Array.from({ length: 32 }, () => 17)))
      )
    ).toThrow(/unverified application ID/)
    expect(() => registry.register(plugin('unlisted'))).toThrow(
      /unverified application ID/
    )
    expect(registry.list()).toEqual([])
  })

  it('requires the writer to match the declared identity at registration', () => {
    const registry = createTargetRegistry({ existing: hex(id) })
    expect(() =>
      registry.register({
        ...plugin('existing'),
        create: () => writer({ ...app(id), name: 'Other app' })
      })
    ).toThrow(/identity changed/)
    expect(registry.list()).toEqual([])
  })

  it('offers only declared identity modes and verifies the writer before use', () => {
    const registry = createTargetRegistry({ existing: hex(id) })
    registry.register({
      ...plugin('existing'),
      access: { existing: true, create: false }
    })
    expect(registry.list().map(({ key, modes }) => ({ key, modes }))).toEqual([
      { key: 'existing', modes: ['existing'] }
    ])
    expect(
      Array.from(registry.get('existing')!.create().getAppMeta().id)
    ).toEqual(Array.from(id))
  })

  it('rejects a writer whose app identity changes after registration', () => {
    const registry = createTargetRegistry({ change: hex(id) })
    let identity = app(id)
    registry.register({ ...plugin('change'), create: () => writer(identity) })
    identity = app(Uint8Array.from({ length: 32 }, (_, n) => 255 - n))
    expect(() => registry.get('change')?.create()).toThrow(/identity changed/)
  })

  it('rejects targets that have no supported identity mode', () => {
    const registry = createTargetRegistry({ empty: hex(id) })
    expect(() =>
      registry.register({
        ...plugin('empty'),
        access: { existing: false, create: false }
      })
    ).toThrow(/identity mode/)
    expect(registry.list()).toEqual([])
  })
})
