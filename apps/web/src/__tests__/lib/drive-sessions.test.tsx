import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  clearDriveSession,
  clearDriveSessions,
  driveSessionProviders,
  loadDriveSession,
  saveDriveSession
} from '@/lib/drive-sessions'

const session = (
  overrides: Partial<{
    accessToken: string
    expiresAt: number
    refreshToken?: string
  }> = {}
) => ({
  accessToken: 'access-token',
  expiresAt: Date.now() + 3600_000,
  scopes: ['files.read'],
  ...overrides
})

beforeEach(() => {
  sessionStorage.clear()
  vi.useRealTimers()
})
afterEach(() => sessionStorage.clear())

it('keeps a drive sign-in across a reload and forgets it when cleared', () => {
  saveDriveSession('dropbox', session())
  expect(sessionStorage.length).toBe(1)
  expect(loadDriveSession('dropbox')).toMatchObject({
    accessToken: 'access-token',
    scopes: ['files.read']
  })
  clearDriveSession('dropbox')
  expect(loadDriveSession('dropbox')).toBeNull()
  expect(driveSessionProviders()).toEqual([])
})

it('writes only the fields that make a session', () => {
  saveDriveSession('dropbox', {
    ...session({ refreshToken: 'refresh' }),
    accountId: 'extra'
  } as never)
  const raw = sessionStorage.getItem('sozos.drive-session.dropbox')!
  expect(Object.keys(JSON.parse(raw)).sort()).toEqual([
    'accessToken',
    'expiresAt',
    'refreshToken',
    'scopes'
  ])
})

it('hands an expired token to a provider that can renew it from its own cache', () => {
  saveDriveSession('onedrive', session({ expiresAt: Date.now() - 1000 }))
  // MSAL keeps the account; the lapsed access token is the reason to ask it again.
  expect(loadDriveSession('onedrive', { allowExpired: true })).toMatchObject({
    accessToken: 'access-token'
  })
  // Still on disk for the provider that can use it; a provider that cannot shall
  // not be handed a dead token.
  expect(sessionStorage.getItem('sozos.drive-session.onedrive')).not.toBeNull()
  expect(loadDriveSession('onedrive')).toBeNull()
})

it('drops an expired token that cannot be renewed', () => {
  saveDriveSession('gdrive', session({ expiresAt: Date.now() - 1000 }))
  expect(loadDriveSession('gdrive')).toBeNull()
  // Removed: the next reload must not read it again.
  expect(sessionStorage.getItem('sozos.drive-session.gdrive')).toBeNull()
})

it('keeps an expired token the provider can renew', () => {
  saveDriveSession(
    'dropbox',
    session({ expiresAt: Date.now() - 1000, refreshToken: 'refresh' })
  )
  expect(loadDriveSession('dropbox')).toMatchObject({ refreshToken: 'refresh' })
})

it('forgets a record it cannot read instead of failing the screen', () => {
  sessionStorage.setItem('sozos.drive-session.dropbox', '{ half-written')
  expect(loadDriveSession('dropbox')).toBeNull()
  expect(sessionStorage.getItem('sozos.drive-session.dropbox')).toBeNull()
  sessionStorage.setItem(
    'sozos.drive-session.dropbox',
    JSON.stringify({ accessToken: '', expiresAt: 1, scopes: [] })
  )
  expect(loadDriveSession('dropbox')).toBeNull()
})

it('clears every provider at once and survives storage being unavailable', () => {
  saveDriveSession('dropbox', session())
  saveDriveSession('onedrive', session())
  expect(driveSessionProviders().sort()).toEqual(['dropbox', 'onedrive'])
  clearDriveSessions()
  expect(driveSessionProviders()).toEqual([])
  const refused = vi
    .spyOn(globalThis, 'sessionStorage', 'get')
    .mockImplementation(() => {
      throw new Error('storage is blocked')
    })
  expect(() => saveDriveSession('dropbox', session())).not.toThrow()
  expect(loadDriveSession('dropbox')).toBeNull()
  expect(driveSessionProviders()).toEqual([])
  refused.mockRestore()
})
