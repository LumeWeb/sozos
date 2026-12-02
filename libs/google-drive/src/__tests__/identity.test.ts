import { afterEach, expect, it, vi } from 'vitest'
import { GoogleDriveProvider } from '..'

class Script extends EventTarget {
  src = ''
  async = false
  remove = vi.fn()
}
afterEach(() => vi.unstubAllGlobals())
function readyClient() {
  return {
    accounts: {
      oauth2: {
        initTokenClient: (config: { callback(data: unknown): void }) => ({
          requestAccessToken: () =>
            config.callback({
              access_token: 'synthetic-token',
              expires_in: 3600
            })
        })
      }
    }
  }
}

it('prepares a slow Google script before allowing a new popup gesture', async () => {
  vi.stubGlobal('google', undefined)
  const urls: string[] = []
  vi.stubGlobal('document', {
    createElement: () => new Script(),
    head: {
      appendChild(script: Script) {
        urls.push(script.src)
        vi.stubGlobal('google', readyClient())
        queueMicrotask(() => script.dispatchEvent(new Event('load')))
      }
    }
  })
  const provider = new GoogleDriveProvider({ clientId: 'configured-client' })
  await provider.preparePopupAuth()
  expect(urls).toEqual(['https://accounts.google.com/gsi/client'])
  expect(provider.preparePopupAuth()).toBeUndefined()
  expect((await provider.authenticate()).accessToken).toBe('synthetic-token')
})

it('loads the Google identity script before requesting a token when it is not preinstalled', async () => {
  vi.stubGlobal('google', undefined)
  const urls: string[] = []
  vi.stubGlobal('document', {
    createElement: () => new Script(),
    head: {
      appendChild(script: Script) {
        urls.push(script.src)
        vi.stubGlobal('google', readyClient())
        queueMicrotask(() => script.dispatchEvent(new Event('load')))
      }
    }
  })
  const outcome = await new GoogleDriveProvider({
    clientId: 'configured-client'
  })
    .authenticate()
    .catch((error) => error)
  expect(outcome).toMatchObject({ accessToken: 'synthetic-token' })
  expect(urls).toEqual(['https://accounts.google.com/gsi/client'])
})

it('reports a script load failure and allows a later sign-in attempt', async () => {
  vi.stubGlobal('google', undefined)
  let attempts = 0
  vi.stubGlobal('document', {
    createElement: () => new Script(),
    head: {
      appendChild(script: Script) {
        attempts++
        if (attempts === 1)
          queueMicrotask(() => script.dispatchEvent(new Event('error')))
        else {
          vi.stubGlobal('google', readyClient())
          queueMicrotask(() => script.dispatchEvent(new Event('load')))
        }
      }
    }
  })
  const provider = new GoogleDriveProvider({ clientId: 'configured-client' })
  await expect(provider.authenticate()).rejects.toThrow(
    'Unable to load Google sign-in'
  )
  expect((await provider.authenticate()).accessToken).toBe('synthetic-token')
  expect(attempts).toBe(2)
})

/** A token client that never answers on its own, and reports what it is told to. */
function silentClient() {
  let report: (error: { type: string; message?: string }) => void = () => {}
  const google = {
    accounts: {
      oauth2: {
        initTokenClient: (config: {
          error_callback(error: { type: string; message?: string }): void
        }) => {
          report = config.error_callback
          return { requestAccessToken: () => {} }
        }
      }
    }
  }
  return { google, closed: () => report({ type: 'popup_closed' }) }
}

it('says a sign-in the person closed was cancelled, not unanswered', async () => {
  const { google, closed } = silentClient()
  vi.stubGlobal('google', google)
  const provider = new GoogleDriveProvider({ clientId: 'configured-client' })
  const pending = provider.authenticate().catch((error: unknown) => error)
  closed()
  await expect(pending).resolves.toMatchObject({
    message: 'Sign-in cancelled'
  })
})

it('leaves a window that is still open alone, however long the person takes', async () => {
  vi.useFakeTimers()
  try {
    const { google } = silentClient()
    vi.stubGlobal('google', google)
    const provider = new GoogleDriveProvider({ clientId: 'configured-client' })
    let settled = false
    void provider.authenticate().then(
      () => {
        settled = true
      },
      () => {
        settled = true
      }
    )
    // Five minutes on the account chooser and a second factor is not a failure.
    await vi.advanceTimersByTimeAsync(300_000)
    expect(settled).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

it('ends a silent renewal nobody answers, because no window can be closed', async () => {
  vi.useFakeTimers()
  try {
    const { google } = silentClient()
    vi.stubGlobal('google', google)
    const provider = new GoogleDriveProvider({ clientId: 'configured-client' })
    let outcome: unknown = null
    void provider.refreshAuth().catch((error: unknown) => {
      outcome = error
    })
    // A renewal posts its answer into the page rather than a window: there is
    // nothing a person can close to say they gave up, so the wait has an end.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(outcome).toMatchObject({
      message:
        'Google Drive could not renew access. Reconnect Google Drive to continue.'
    })
  } finally {
    vi.useRealTimers()
  }
})

it('says to reconnect when a renewal closes, because no window was shown', async () => {
  const { google, closed } = silentClient()
  vi.stubGlobal('google', google)
  const provider = new GoogleDriveProvider({ clientId: 'configured-client' })
  const pending = provider.refreshAuth().catch((error: unknown) => error)
  closed()
  // Nobody closed anything: a silent attempt is not a window a person can see,
  // so telling them they cancelled would name an act they did not perform.
  await expect(pending).resolves.toMatchObject({
    message:
      'Google Drive could not renew access. Reconnect Google Drive to continue.'
  })
})
