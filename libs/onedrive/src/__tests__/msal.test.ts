import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OneDriveProvider } from '..'

const msal = vi.hoisted(() => ({
  create: vi.fn(),
  initialize: vi.fn(),
  loginPopup: vi.fn(),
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
    loginPopup(request: unknown) {
      return msal.loginPopup(request)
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

/** Lets every pending microtask and timer in the attempt run out. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1)
    await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  msal.initialize.mockResolvedValue(undefined)
  msal.getAllAccounts.mockReturnValue([])
  msal.loginPopup.mockResolvedValue(result('first'))
  msal.acquireTokenSilent.mockResolvedValue(result('renewed'))
})
afterEach(() => {
  resetSync()
  vi.clearAllMocks()
})

it("does not let the abandoned attempt take the next press' shared promise", async () => {
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html'
  })
  await provider.preparePopupAuth()

  let abandon: (value: unknown) => void = () => {}
  msal.loginPopup.mockReturnValueOnce(
    new Promise((resolve) => {
      abandon = resolve
    })
  )
  const controller = new AbortController()
  const first = provider.authenticate(controller.signal)
  controller.abort()
  await expect(first).rejects.toThrow('Sign-in cancelled')

  // A live attempt of its own, which the abandoned one must not disturb.
  let live: (value: unknown) => void = () => {}
  msal.loginPopup.mockReturnValueOnce(
    new Promise((resolve) => {
      live = resolve
    })
  )
  const second = provider.authenticate()
  await settle()
  expect(msal.loginPopup).toHaveBeenCalledTimes(2)

  // The abandoned window answers now. Its bookkeeping must leave the live
  // attempt's promise alone, or the next press opens a second Microsoft window.
  abandon(result('abandoned'))
  await settle()
  const third = provider.authenticate()
  await settle()
  expect(msal.loginPopup).toHaveBeenCalledTimes(2)

  live(result('live'))
  await expect(second).resolves.toMatchObject({ accessToken: 'live' })
  await expect(third).resolves.toMatchObject({ accessToken: 'live' })
})

it('does not run stale-interaction recovery for an attempt somebody cancelled', async () => {
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html'
  })
  await provider.preparePopupAuth()

  let refuse: (cause: unknown) => void = () => {}
  msal.loginPopup.mockReturnValueOnce(
    new Promise((_resolve, reject) => {
      refuse = reject
    })
  )
  const controller = new AbortController()
  const first = provider.authenticate(controller.signal)
  controller.abort()
  await expect(first).rejects.toThrow('Sign-in cancelled')

  let live: (value: unknown) => void = () => {}
  msal.loginPopup.mockReturnValueOnce(
    new Promise((resolve) => {
      live = resolve
    })
  )
  const second = provider.authenticate()
  await settle()

  // The cancelled attempt fails the way a popup left behind does. Recovery here
  // would throw away the live client, clear the flag its open window owns, and
  // open a window nobody asked for.
  refuse({
    errorCode: 'interaction_in_progress',
    errorMessage: 'Interaction is currently in progress'
  })
  await settle()
  await expect(first).rejects.toThrow('Sign-in cancelled')
  // Recovery would have cleared the interaction flag and started a third
  // `loginPopup` by now.
  await settle()
  expect(msal.loginPopup).toHaveBeenCalledTimes(2)

  live(result('live'))
  await expect(second).resolves.toMatchObject({ accessToken: 'live' })
})

it('says a cancelled sign-in was cancelled, drops the abandoned answer, and leaves no second step', async () => {
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html'
  })
  await provider.preparePopupAuth()

  let answer: (value: unknown) => void = () => {}
  msal.loginPopup.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve
    })
  )
  const controller = new AbortController()
  const pending = provider.authenticate(controller.signal)
  controller.abort()
  await expect(pending).rejects.toThrow('Sign-in cancelled')

  // The window the person closed answers anyway; it is not a connection.
  answer(result('late'))
  await Promise.resolve()
  await Promise.resolve()
  await expect(
    (async () => {
      for await (const entry of provider.listFolder('root')) {
        void entry
        // Draining the listing is what asks the drive for a session.
      }
    })()
  ).rejects.toThrow('Not authenticated')

  // And the next press signs in, rather than asking to continue the one they
  // cancelled.
  msal.loginPopup.mockResolvedValueOnce(result('second'))
  await expect(provider.authenticate()).resolves.toMatchObject({
    accessToken: 'second'
  })
  expect(msal.loginPopup).toHaveBeenCalledTimes(2)
})

it('points the relay at the site root, wherever the redirect comes back to', async () => {
  // A configured redirect in another directory still comes back to a site that
  // serves the relay page at its root; climbing from the redirect's own path
  // would name a page nothing serves, and the person would get a 404 window.
  const nested = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/auth/callback.html'
  })
  await nested.preparePopupAuth()
  expect(msal.create).toHaveBeenLastCalledWith(
    expect.objectContaining({
      auth: expect.objectContaining({
        popupRelayUri: 'https://sozos.example/popup-relay.html'
      })
    })
  )

  // A relative redirect has no origin of its own, so the page's is the one used
  // rather than a parse failure the person cannot read.
  vi.stubGlobal('location', {
    href: 'https://drive.example/redirect.html',
    origin: 'https://drive.example'
  })
  try {
    const relative = new OneDriveProvider({
      clientId: 'public-app-id',
      redirectUri: '/redirect.html'
    })
    await relative.preparePopupAuth()
    expect(msal.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        auth: expect.objectContaining({
          popupRelayUri: 'https://drive.example/popup-relay.html'
        })
      })
    )
  } finally {
    vi.unstubAllGlobals()
  }
})

it('names the page origin the relay needs, and refuses one that has none', async () => {
  // The relay page is opened from the document, so its origin is the one MSAL
  // accepts; a redirect on another origin cannot move it.
  vi.stubGlobal('location', {
    href: 'https://app.example/',
    origin: 'https://app.example'
  })
  try {
    const elsewhere = new OneDriveProvider({
      clientId: 'public-app-id',
      redirectUri: 'https://sozos.example/auth/callback.html'
    })
    await elsewhere.preparePopupAuth()
    expect(msal.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        auth: expect.objectContaining({
          popupRelayUri: 'https://app.example/popup-relay.html'
        })
      })
    )
  } finally {
    vi.unstubAllGlobals()
  }

  // A custom scheme has no origin to serve a page from. That is a refusal with
  // a name, not a parse failure out of a URL constructor.
  vi.stubGlobal('location', { href: 'sozos://callback', origin: 'null' })
  try {
    const native = new OneDriveProvider({
      clientId: 'public-app-id',
      redirectUri: 'sozos://callback'
    })
    await expect(native.preparePopupAuth()).rejects.toThrow(
      'OneDrive sign-in needs a page origin to relay through, and none is available here.'
    )
  } finally {
    vi.unstubAllGlobals()
  }

  // A shell document is opaque but real, and a relative redirect there has no
  // origin to name a page from: resolving it against a made-up base would point
  // the sign-in window at a host nothing runs on.
  vi.stubGlobal('location', {
    href: 'file:///sozos/index.html',
    origin: 'null'
  })
  try {
    const shell = new OneDriveProvider({
      clientId: 'public-app-id',
      redirectUri: '/redirect.html'
    })
    await expect(shell.preparePopupAuth()).rejects.toThrow(
      'OneDrive sign-in needs a page origin to relay through, and none is available here.'
    )

    // A shell document that does name an absolute redirect keeps it: the page
    // named there is the one MSAL is told, and MSAL refuses it itself for not
    // being the document's — a named refusal, not a second opinion here.
    const named = new OneDriveProvider({
      clientId: 'public-app-id',
      redirectUri: 'https://sozos.example/redirect.html'
    })
    await named.preparePopupAuth()
    expect(msal.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        auth: expect.objectContaining({
          popupRelayUri: 'https://sozos.example/popup-relay.html'
        })
      })
    )
  } finally {
    vi.unstubAllGlobals()
  }
})

it('initializes the Microsoft popup client before requesting a fresh sign-in gesture', async () => {
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html'
  })
  await provider.preparePopupAuth()
  expect(msal.create).toHaveBeenCalledOnce()
  expect(provider.preparePopupAuth()).toBeUndefined()
  await provider.authenticate()
  expect(msal.loginPopup).toHaveBeenCalledOnce()
  expect(msal.create).toHaveBeenCalledOnce()
})

it('authenticates through the browser-only Microsoft bridge without exposing a refresh token', async () => {
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html'
  })
  const session = await provider.authenticate()
  expect(msal.create).toHaveBeenCalledWith({
    auth: {
      clientId: 'public-app-id',
      authority: 'https://login.microsoftonline.com/common',
      redirectUri: 'https://sozos.example/redirect.html',
      // Served beside the bridge, by the site, and opened in place of the
      // provider so the window that watches the sign-in is of our origin.
      popupRelayUri: 'https://sozos.example/popup-relay.html',
      popupRelayProtocolVersion: 2
    },
    cache: { cacheLocation: 'sessionStorage' }
  })
  expect(msal.loginPopup).toHaveBeenCalledWith({
    scopes: ['Files.Read', 'User.Read'],
    redirectUri: 'https://sozos.example/redirect.html'
  })
  expect(session).toMatchObject({
    accessToken: 'first',
    scopes: ['Files.Read', 'User.Read']
  })
  expect(session.refreshToken).toBeUndefined()
})

it('renews only the same Microsoft account through the browser client', async () => {
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html'
  })
  await provider.authenticate()
  expect((await provider.refreshAuth()).accessToken).toBe('renewed')
  expect(msal.acquireTokenSilent).toHaveBeenCalledWith({
    account: expect.objectContaining(account),
    scopes: ['Files.Read', 'User.Read']
  })
  msal.acquireTokenSilent.mockResolvedValueOnce(
    result('foreign', 'another-account')
  )
  await expect(provider.refreshAuth()).rejects.toThrow(/account.*changed/i)
  expect(msal.loginPopup).toHaveBeenCalledTimes(1)
})

it('requires an explicit reconnect if Microsoft cannot renew silently', async () => {
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html'
  })
  await provider.authenticate()
  msal.acquireTokenSilent.mockRejectedValueOnce(
    new Error('interaction_required')
  )
  await expect(provider.refreshAuth()).rejects.toThrow(/reconnect OneDrive/i)
  expect(msal.loginPopup).toHaveBeenCalledTimes(1)
})

it('shares one sign-in instead of opening a second popup', async () => {
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html'
  })
  const [first, second] = await Promise.all([
    provider.authenticate(),
    provider.authenticate()
  ])
  expect(msal.loginPopup).toHaveBeenCalledOnce()
  expect(first).toBe(second)
})

it('rebuilds the client and asks once more when MSAL reports a stale interaction', async () => {
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html'
  })
  msal.loginPopup.mockRejectedValueOnce({
    errorCode: 'interaction_in_progress',
    message: 'Interaction is currently in progress'
  })
  const session = await provider.authenticate()
  expect(msal.loginPopup).toHaveBeenCalledTimes(2)
  // A fresh client is the reset: the status lived in the cache it was built with.
  expect(msal.create).toHaveBeenCalledTimes(2)
  expect(session.accessToken).toBe('first')
  expect((await provider.refreshAuth()).accessToken).toBe('renewed')
})

it('retries a stale interaction exactly once, then says what to do', async () => {
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html'
  })
  msal.loginPopup.mockRejectedValue({
    errorCode: 'interaction_in_progress',
    message: 'Interaction is currently in progress'
  })
  await expect(provider.authenticate()).rejects.toThrow(
    /close any Microsoft sign-in window/i
  )
  expect(msal.loginPopup).toHaveBeenCalledTimes(2)
  // The failed attempt frees the slot: a later press tries again.
  msal.loginPopup.mockResolvedValueOnce(result('after-reset'))
  expect((await provider.authenticate()).accessToken).toBe('after-reset')
})

it('translates a closed sign-in window into something a person can act on', async () => {
  const provider = new OneDriveProvider({
    clientId: 'public-app-id',
    redirectUri: 'https://sozos.example/redirect.html'
  })
  msal.loginPopup.mockRejectedValueOnce({
    errorCode: 'popup_window_error',
    message: 'Popup window was closed'
  })
  await expect(provider.authenticate()).rejects.toThrow(
    /closed before it finished/i
  )
  expect(msal.loginPopup).toHaveBeenCalledOnce()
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
  expect(msal.loginPopup).not.toHaveBeenCalled()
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
  await provider.authenticate()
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
