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
