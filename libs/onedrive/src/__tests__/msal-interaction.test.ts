/**
 * MSAL stores its "an interaction is in progress" flag in the tab, so rebuilding
 * the client cannot reset it. These tests pin the key MSAL reads and the effect of
 * clearing it.
 */
import { readFileSync } from 'node:fs'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  MSAL_INTERACTION_KEY,
  OneDriveProvider,
  forgetMsalCache,
  forgetMsalInteraction
} from '..'
import { createTestSession } from '@sozos/cloud/testing'

/** The tab's storage, in memory, so the test does not depend on the runtime's. */
function memoryStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() {
      return entries.size
    },
    clear: () => entries.clear(),
    getItem: (key) => entries.get(key) ?? null,
    key: (index) => [...entries.keys()][index] ?? null,
    removeItem: (key) => void entries.delete(key),
    setItem: (key, value) => void entries.set(key, value)
  }
}

beforeEach(() => {
  vi.stubGlobal('sessionStorage', memoryStorage())
})

it('names the key MSAL reads, under MSAL’s own prefix', () => {
  // Read MSAL's own constant out of the installed package:
  // `${PREFIX}.${TemporaryCacheKeys.INTERACTION_STATUS_KEY}`.
  const source = readFileSync(
    new URL(
      '../../node_modules/@azure/msal-browser/dist/cache/CacheKeys.mjs',
      import.meta.url
    ),
    'utf8'
  )
  expect(source).toContain('const PREFIX = "msal"')
  const constants = readFileSync(
    new URL(
      '../../node_modules/@azure/msal-browser/dist/utils/BrowserConstants.mjs',
      import.meta.url
    ),
    'utf8'
  )
  expect(constants).toContain('INTERACTION_STATUS_KEY: "interaction.status"')
  expect(MSAL_INTERACTION_KEY).toBe('msal.interaction.status')
})

it('removes only the stale flag, never the cached account', () => {
  sessionStorage.setItem(
    MSAL_INTERACTION_KEY,
    JSON.stringify({ clientId: 'c', type: 'popup' })
  )
  sessionStorage.setItem('msal.account.keys', '["home-account"]')
  sessionStorage.setItem('msal.c.token.keys', '{"idToken":["home-account"]}')
  forgetMsalInteraction(sessionStorage)
  expect(sessionStorage.getItem(MSAL_INTERACTION_KEY)).toBeNull()
  // What makes a reload silent must survive: only the interaction flag is stale.
  expect(sessionStorage.getItem('msal.account.keys')).toBe('["home-account"]')
  expect(sessionStorage.getItem('msal.c.token.keys')).toBe(
    '{"idToken":["home-account"]}'
  )
})

it('survives storage that refuses access', () => {
  const blocked = {
    removeItem() {
      throw new Error('blocked')
    }
  } as unknown as Storage
  expect(() => forgetMsalInteraction(blocked)).not.toThrow()
  expect(() => forgetMsalInteraction(undefined)).not.toThrow()
})

it('forgets the cached account on disconnect, so the next connect asks again', () => {
  sessionStorage.setItem(MSAL_INTERACTION_KEY, '{}')
  sessionStorage.setItem('msal.account.keys', '["home-account"]')
  sessionStorage.setItem('msal.c.token.keys', '{"idToken":["home-account"]}')
  sessionStorage.setItem(
    'sozos.drive-session.onedrive',
    '{"accessToken":"kept-elsewhere"}'
  )
  forgetMsalCache(sessionStorage)
  expect(sessionStorage.length).toBe(1)
  // Disconnect is the person saying "not this account": every MSAL key goes.
  expect(sessionStorage.getItem('sozos.drive-session.onedrive')).toBe(
    '{"accessToken":"kept-elsewhere"}'
  )
})

it('leaves unrelated tab storage alone when there is no MSAL cache', () => {
  sessionStorage.setItem('sozos.image-previews', 'on')
  forgetMsalCache(sessionStorage)
  expect(sessionStorage.getItem('sozos.image-previews')).toBe('on')
})

it('clears only the entries that belong to one client', () => {
  vi.stubGlobal('sessionStorage', memoryStorage())
  sessionStorage.setItem('msal.other-client.account.keys', '["someone"]')
  sessionStorage.setItem('msal.this-client.account.keys', '["home"]')
  forgetMsalCache(sessionStorage, 'this-client')
  expect(sessionStorage.getItem('msal.other-client.account.keys')).toBe(
    '["someone"]'
  )
  expect(sessionStorage.getItem('msal.this-client.account.keys')).toBeNull()
})

it('keeps advertising an account another connection still holds', () => {
  vi.stubGlobal('sessionStorage', memoryStorage())
  sessionStorage.setItem('msal.account.keys', '["home","work"]')
  sessionStorage.setItem('msal.this-client.accesstoken.home', 'token')
  sessionStorage.setItem('msal.other-client.accesstoken.work', 'token')
  forgetMsalCache(sessionStorage, 'this-client')
  // The advertisement is what makes the other connection's session renewable, so it
  // stays as long as the entries it points at do.
  expect(sessionStorage.getItem('msal.account.keys')).toBe('["work"]')
  expect(sessionStorage.getItem('msal.this-client.accesstoken.home')).toBeNull()
})

it('removes the account record, which carries no client id', () => {
  vi.stubGlobal('sessionStorage', memoryStorage())
  sessionStorage.setItem('msal.account.keys', '["home"]')
  sessionStorage.setItem('msal.this-client.accesstoken.home', 'token')
  // MSAL's record of the account itself: keyed by the home id, no client id in it.
  sessionStorage.setItem('msal.home-login.windows.net-tenant', '{"idToken":{}}')
  forgetMsalCache(sessionStorage, 'this-client')
  expect(
    sessionStorage.getItem('msal.home-login.windows.net-tenant')
  ).toBeNull()
})

it('keeps a record two connections share for one account', () => {
  vi.stubGlobal('sessionStorage', memoryStorage())
  sessionStorage.setItem('msal.account.keys', '["home"]')
  sessionStorage.setItem('msal.home-login.windows.net-tenant', '{"idToken":{}}')
  sessionStorage.setItem('msal.this-client.accesstoken.home', 'token')
  sessionStorage.setItem('msal.other-client.accesstoken.home', 'token')
  forgetMsalCache(sessionStorage, 'this-client')
  // The account is still connected elsewhere, so its record and its advertisement stay.
  expect(
    sessionStorage.getItem('msal.home-login.windows.net-tenant')
  ).not.toBeNull()
  expect(sessionStorage.getItem('msal.account.keys')).toBe('["home"]')
  expect(sessionStorage.getItem('msal.other-client.accesstoken.home')).toBe(
    'token'
  )
  expect(sessionStorage.getItem('msal.this-client.accesstoken.home')).toBeNull()
})

it('removes the tokens even when the advertisement cannot be read', () => {
  vi.stubGlobal('sessionStorage', memoryStorage())
  sessionStorage.setItem('msal.account.keys', 'not json')
  sessionStorage.setItem('msal.this-client.accesstoken.home', 'token')
  forgetMsalCache(sessionStorage, 'this-client')
  expect(sessionStorage.getItem('msal.this-client.accesstoken.home')).toBeNull()
})

it('clears the account advertisement with the last account it lists', () => {
  vi.stubGlobal('sessionStorage', memoryStorage())
  sessionStorage.setItem('msal.account.keys', '["home"]')
  sessionStorage.setItem('msal.this-client.accesstoken.home', 'token')
  forgetMsalCache(sessionStorage, 'this-client')
  expect(sessionStorage.getItem('msal.account.keys')).toBeNull()
})

it('disconnects one connection without clearing another', () => {
  vi.stubGlobal('sessionStorage', memoryStorage())
  sessionStorage.setItem('msal.account.keys', '["home"]')
  sessionStorage.setItem('msal.this-client.accesstoken.home', 'token')
  sessionStorage.setItem('msal.other-client.accesstoken.home', 'other-token')
  const provider = new OneDriveProvider({
    clientId: 'this-client',
    redirectUri: 'https://sozos.example/redirect.html'
  })
  provider.restoreSession(createTestSession())
  provider.disconnect()
  // The provider passes its own client id, which is what keeps the other connection
  // signed in.
  expect(sessionStorage.getItem('msal.other-client.accesstoken.home')).toBe(
    'other-token'
  )
  expect(sessionStorage.getItem('msal.this-client.accesstoken.home')).toBeNull()
})

it('keeps the account list when another connection still needs it', () => {
  vi.stubGlobal('sessionStorage', memoryStorage())
  sessionStorage.setItem('msal.account.keys', 'not json')
  sessionStorage.setItem('msal.this-client.accesstoken.home', 'token')
  sessionStorage.setItem('msal.other-client.accesstoken.work', 'other-token')
  forgetMsalCache(sessionStorage, 'this-client')
  // The list cannot be pruned, and the other connection's account is still in the tab.
  expect(sessionStorage.getItem('msal.account.keys')).toBe('not json')
  expect(sessionStorage.getItem('msal.this-client.accesstoken.home')).toBeNull()
  expect(sessionStorage.getItem('msal.other-client.accesstoken.work')).toBe(
    'other-token'
  )
})
