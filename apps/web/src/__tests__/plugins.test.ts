import { describe, it, expect } from 'vitest'
import {
  cloudRegistry,
  storageApplications,
  registerAllPlugins
} from '@/plugins'
import { nextcloudPlugin } from '@sozos/nextcloud'
import { koofrPlugin } from '@sozos/koofr'

describe('plugins', () => {
  it('cloudRegistry.listProviders() returns every drive this build knows', () => {
    registerAllPlugins()
    const providers = cloudRegistry.listProviders()
    expect(providers).toContain('google-drive')
    expect(providers).toContain('dropbox')
    expect(providers).toContain('onedrive')
    expect(providers).toContain('nextcloud')
    expect(providers).toContain('koofr')
    expect(providers).toContain('local-files')
    expect(providers).toHaveLength(6)
  })

  it('storageApplications has sia-storage key', () => {
    registerAllPlugins()
    expect(storageApplications.has('sia-storage')).toBe(true)
  })

  it('offers only the build-verified Sia Storage app identity with both supported access intents', () => {
    registerAllPlugins()
    const targets = storageApplications.list()
    expect(targets).toHaveLength(1)
    expect(
      Array.from(targets[0]!.app.id, (byte) =>
        byte.toString(16).padStart(2, '0')
      ).join('')
    ).toBe('ac38d91cfb250d50820a0c658628662b8c2dcfc6a5f3fe4d5755eb0a7b67eeac')
    expect(targets[0]!.modes).toEqual(['existing', 'create'])
    expect(targets[0]!.app.name).toBe('Sia Storage')
  })

  it('koofr plugin requires account and app credentials', () => {
    expect(
      koofrPlugin.create({
        email: 'alice@example.test',
        appPassword: 'app-pass'
      }).name
    ).toBe('koofr')
  })

  it('nextcloud plugin requires server and app credentials', () => {
    expect(
      nextcloudPlugin.create({
        serverUrl: 'https://cloud.example.test',
        username: 'alice',
        appPassword: 'app-secret'
      }).name
    ).toBe('nextcloud')
  })

  it('registerAllPlugins is idempotent', () => {
    registerAllPlugins()
    registerAllPlugins()
    const providers = cloudRegistry.listProviders()
    expect(providers).toHaveLength(6)
    expect(storageApplications.size).toBe(1)
  })
})
