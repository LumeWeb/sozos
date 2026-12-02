import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OneDriveProvider } from '..'

const msal = vi.hoisted(() => ({
  create: vi.fn(),
  initialize: vi.fn(),
  loginRedirect: vi.fn(),
  handleRedirectPromise: vi.fn(),
  acquireTokenSilent: vi.fn(),
  getAllAccounts: vi.fn()
}))
vi.mock('@azure/msal-browser', () => ({
  PublicClientApplication: class {
    constructor(config: unknown) {
      msal.create(config)
    }
    initialize() {
      return msal.initialize()
    }
    loginRedirect(request: unknown) {
      return msal.loginRedirect(request)
    }
    handleRedirectPromise(options: unknown) {
      return msal.handleRedirectPromise(options)
    }
    acquireTokenSilent(request: unknown) {
      return msal.acquireTokenSilent(request)
    }
    getAllAccounts() {
      return msal.getAllAccounts()
    }
  }
}))
const account = { homeAccountId: 'personal-account' }
const result = (token: string, id = 'personal-account') => ({
  accessToken: token,
  account: { homeAccountId: id },
  expiresOn: new Date(Date.now() + 3600_000),
  scopes: ['Files.Read', 'User.Read']
})

const newProvider = () =>
  new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/'
  })

/** The tab's storage, as a Map: this suite runs where no browser provides one. */
function fakeStorage(): Storage {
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

let store: Storage

beforeEach(() => {
  store = fakeStorage()
  vi.stubGlobal('sessionStorage', store)
  msal.initialize.mockResolvedValue(undefined)
  msal.getAllAccounts.mockReturnValue([])
  msal.loginRedirect.mockResolvedValue(undefined)
  msal.handleRedirectPromise.mockResolvedValue(null)
  msal.acquireTokenSilent.mockResolvedValue(result('renewed'))
})
afterEach(() => {
  resetSync()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('leaves for Microsoft’s sign-in page instead of opening a window', async () => {
  const drive = newProvider()
  await expect(drive.authenticate()).rejects.toThrow(/did not open/i)
  expect(msal.loginRedirect).toHaveBeenCalledWith({
    scopes: ['Files.Read', 'User.Read'],
    redirectUri: 'https://sozos.example/'
  })
})

it('reads the answer off the page a redirect came back to', async () => {
  const drive = newProvider()
  msal.handleRedirectPromise.mockResolvedValueOnce(result('first'))
  const session = await drive.completeSignIn()
  // Where it landed, not after a navigation: a reload loses the answer.
  expect(msal.handleRedirectPromise).toHaveBeenCalledWith({
    navigateToLoginRequestUrl: false
  })
  expect(session).toMatchObject({
    accessToken: 'first',
    scopes: ['Files.Read', 'User.Read']
  })
  // The connection is the page's, not the press': the drive holds it now.
  expect((await drive.refreshAuth()).accessToken).toBe('renewed')
})

it('says this load is not a return, so nothing is adopted', async () => {
  const drive = newProvider()
  await expect(drive.completeSignIn()).resolves.toBeNull()
  expect(msal.handleRedirectPromise).toHaveBeenCalledOnce()
})

it('does not leave the page when the press was already abandoned', async () => {
  const drive = newProvider()
  const controller = new AbortController()
  controller.abort()
  await expect(drive.authenticate(controller.signal)).rejects.toThrow(
    'Sign-in cancelled'
  )
  expect(msal.loginRedirect).not.toHaveBeenCalled()
})

it('clears a stale interaction and leaves once more', async () => {
  const drive = newProvider()
  msal.loginRedirect.mockRejectedValueOnce({
    errorCode: 'interaction_in_progress',
    message: 'Interaction is currently in progress'
  })
  await expect(drive.authenticate()).rejects.toThrow(/did not open/i)
  // The flag lives in the tab's storage; clearing it is the reset.
  expect(store.getItem('msal.interaction.status')).toBeNull()
  expect(msal.loginRedirect).toHaveBeenCalledTimes(2)
})

it('reports a redirect that was left behind in words a person can act on', async () => {
  const drive = newProvider()
  msal.loginRedirect.mockRejectedValueOnce({
    errorCode: 'user_cancel',
    message: 'User cancelled the flow'
  })
  await expect(drive.authenticate()).rejects.toThrow(
    /was left before it finished/i
  )
})

it('reports Microsoft’s service being unreachable as the thing to check', async () => {
  const drive = newProvider()
  msal.loginRedirect.mockRejectedValueOnce({
    errorCode: 'endpoint_resolution_error',
    message: 'Network request failed'
  })
  await expect(drive.authenticate()).rejects.toThrow(/could not be reached/i)
})

it('keeps a stale interaction off the returning page, and out of the next press', async () => {
  const drive = newProvider()
  msal.handleRedirectPromise.mockRejectedValueOnce({
    errorCode: 'interaction_in_progress',
    message: 'Interaction is currently in progress'
  })
  // Not a session, and not a failure the person caused: the next press works.
  await expect(drive.completeSignIn()).resolves.toBeNull()
  expect(store.getItem('msal.interaction.status')).toBeNull()
  await expect(drive.authenticate()).rejects.toThrow(/did not open/i)
  expect(msal.loginRedirect).toHaveBeenCalledOnce()
})

it('builds the browser-only Microsoft client without exposing a refresh token', async () => {
  const drive = newProvider()
  await drive.completeSignIn()
  expect(msal.create).toHaveBeenCalledWith({
    auth: {
      clientId: 'public-app-id',
      authority: 'https://login.microsoftonline.com/common',
      redirectUri: 'https://sozos.example/'
    },
    cache: { cacheLocation: 'sessionStorage' }
  })
})

it('renews a restored session from the cached account, without a popup', async () => {
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html'
  })
  // A reload: the tab still has MSAL's account cache and the stored session.
  msal.getAllAccounts.mockReturnValue([account])
  provider.restoreSession({
    accessToken: 'from-tab',
    expiresAt: Date.now() + 60_000,
    scopes: ['Files.Read']
  })
  expect((await provider.refreshAuth()).accessToken).toBe('renewed')
  expect(msal.acquireTokenSilent).toHaveBeenCalledWith({
    account: expect.objectContaining(account),
    scopes: ['Files.Read', 'User.Read']
  })
  expect(msal.loginRedirect).not.toHaveBeenCalled()
})

it('adopts no cached account for a restored session that names none', async () => {
  const fetch = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          access_token: 'refreshed',
          expires_in: 3600,
          scope: 'Files.Read User.Read'
        })
      )
  )
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html',
    fetch
  })
  msal.getAllAccounts.mockReturnValue([
    account,
    { ...account, homeAccountId: 'other-home', username: 'other@example.com' }
  ])
  provider.restoreSession({
    accessToken: 'from-tab',
    refreshToken: 'tab-refresh',
    expiresAt: Date.now() + 60_000,
    scopes: ['Files.Read']
  })
  expect((await provider.refreshAuth()).accessToken).toBe('refreshed')
  expect(msal.acquireTokenSilent).not.toHaveBeenCalled()
})

it('drops a cached account adopted after the session it was started for', async () => {
  let release!: () => void
  msal.initialize.mockReturnValue(
    new Promise<void>((resolve) => {
      release = resolve
    })
  )
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html'
  })
  msal.getAllAccounts.mockReturnValue([account])
  provider.restoreSession({
    accessToken: 'from-tab',
    refreshToken: 'tab-refresh',
    expiresAt: Date.now() + 60_000,
    scopes: ['Files.Read']
  })
  provider.disconnect()
  release()
  await expect(provider.refreshAuth()).rejects.toThrow('Reconnect OneDrive')
  expect(msal.acquireTokenSilent).not.toHaveBeenCalled()
})

it('does not renew a restored session as the account an earlier sign-in named', async () => {
  const fetch = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          access_token: 'refreshed',
          expires_in: 3600,
          scope: 'Files.Read User.Read'
        })
      )
  )
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html',
    fetch
  })
  // A sign-in names its account, then the application hands in another session.
  msal.handleRedirectPromise.mockResolvedValueOnce(result('first'))
  await provider.completeSignIn()
  msal.getAllAccounts.mockReturnValue([account])
  provider.restoreSession({
    accessToken: 'from-tab',
    refreshToken: 'tab-refresh',
    expiresAt: Date.now() + 60_000,
    scopes: ['Files.Read']
  })
  expect((await provider.refreshAuth()).accessToken).toBe('refreshed')
  // The cached account belongs to the session the restore replaced.
  expect(msal.acquireTokenSilent).not.toHaveBeenCalled()
})

it('records whether a reload reused the cached account or gave up on it', async () => {
  const logs = createLogRecorder()
  configureSync({
    sinks: { logs: logs.sink },
    loggers: [
      { category: ['logtape', 'meta'], sinks: [] },
      { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
    ]
  })
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html'
  })
  msal.getAllAccounts.mockReturnValue([account])
  provider.restoreSession({
    accessToken: 'from-tab',
    expiresAt: Date.now() + 60_000,
    scopes: ['Files.Read']
  })
  await provider.refreshAuth()

  expect(logs.filter({ categoryPrefix: 'sozos.cloud.onedrive' })).toHaveLength(
    1
  )
  logs.assertLogged({
    category: 'sozos.cloud.onedrive',
    level: 'info',
    message: /cached account/,
    properties: { accounts: 1, matched: 'only' }
  })
})

it('records a cache that could not be read instead of renewing as if it were empty', async () => {
  const logs = createLogRecorder()
  configureSync({
    sinks: { logs: logs.sink },
    loggers: [
      { category: ['logtape', 'meta'], sinks: [] },
      { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
    ]
  })
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html',
    fetch: async () =>
      new Response(
        JSON.stringify({
          access_token: 'refreshed',
          expires_in: 3600,
          scope: 'Files.Read User.Read'
        })
      )
  })
  msal.initialize.mockRejectedValue(new Error('cache is unreadable'))
  provider.restoreSession({
    accessToken: 'from-tab',
    refreshToken: 'tab-refresh',
    expiresAt: Date.now() + 60_000,
    scopes: ['Files.Read']
  })
  await provider.refreshAuth()

  // The retry fails the same way, and says so once.
  expect(logs.filter({ level: 'warning' })).toHaveLength(1)
  logs.assertLogged({
    category: 'sozos.cloud.onedrive',
    level: 'warning',
    message: /cache is unreadable/
  })
  expect(logs.filter({ level: 'debug' }).length).toBeGreaterThan(0)
})
