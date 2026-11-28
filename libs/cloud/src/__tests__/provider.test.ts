import { expect, it } from 'vitest'
import type { FileResource } from '@sozos/contracts'
import {
  CloudRegistry,
  type CloudProvider,
  type CloudProviderPlugin
} from '../provider'
import { SignInKind } from '../sign-in'

function provider(name: string): CloudProvider {
  return {
    name,
    capabilities: { supportsRangeRequests: true },
    describe: async () => ({
      adapter: name,
      deployment: 'api',
      principal: 'p',
      namespace: 'n',
      root: 'r'
    }),
    authenticate: async () => ({ accessToken: 't', expiresAt: 0, scopes: [] }),
    refreshAuth: async () => ({ accessToken: 't', expiresAt: 0, scopes: [] }),
    listFolder: async function* () {},
    readFile: async () => new ReadableStream(),
    getMetadata: async () =>
      ({
        id: 'f',
        name: 'f',
        path: '/f',
        parentId: 'root',
        size: 1,
        modifiedTime: null,
        mimeType: null
      }) as FileResource
  }
}

it('answers with the plugin registered under a key', () => {
  const registry = new CloudRegistry()
  const plugin: CloudProviderPlugin = {
    name: 'drive',
    label: 'Drive',
    signIn: () => ({ kind: SignInKind.Popup }),
    create: () => provider('drive')
  }
  registry.registerPlugin('drive', plugin)
  expect(registry.listProviders()).toEqual(['drive'])
  expect(registry.getPlugin('drive')).toBe(plugin)
  expect(registry.getPlugin('missing')).toBeUndefined()
})

it('refuses a second plugin under one key', () => {
  // Two plugins under one name would make the provider behind a saved session
  // depend on the order the app happened to register them.
  const registry = new CloudRegistry()
  const plugin: CloudProviderPlugin = {
    name: 'drive',
    label: 'Drive',
    signIn: () => ({ kind: SignInKind.Popup }),
    create: () => provider('drive')
  }
  registry.registerPlugin('drive', plugin)
  expect(() => registry.registerPlugin('drive', plugin)).toThrow(
    'already registered'
  )
})

it('refuses a plugin registered under a name it does not answer to', () => {
  const registry = new CloudRegistry()
  const plugin: CloudProviderPlugin = {
    name: 'drive',
    label: 'Drive',
    signIn: () => ({ kind: SignInKind.Popup }),
    create: () => provider('drive')
  }
  expect(() => registry.registerPlugin('other', plugin)).toThrow(
    /does not match/
  )
})
