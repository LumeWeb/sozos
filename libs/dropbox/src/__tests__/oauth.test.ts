import { afterEach, expect, it, vi } from 'vitest'
import { DropboxProvider } from '..'
const origin = 'https://app.example'
afterEach(() => vi.unstubAllGlobals())

it('rejects missing client configuration before opening a provider popup', async () => {
  const open = vi.fn(() => null)
  vi.stubGlobal('open', open)
  vi.stubGlobal('location', { origin })
  await expect(
    new DropboxProvider({
      clientId: '',
      redirectUri: `${origin}/callback/dropbox`
    }).authenticate()
  ).rejects.toThrow('clientId')
  expect(open).not.toHaveBeenCalled()
})

it('exchanges the owned popup code through the configured fetch without using global fetch', async () => {
  const handle = { closed: false, close: vi.fn() }
  const open = vi.fn(() => handle)
  let listener!: (event: MessageEvent) => void
  vi.stubGlobal('open', open)
  vi.stubGlobal('location', { origin })
  vi.stubGlobal(
    'addEventListener',
    vi.fn((_type, callback) => {
      listener = callback
    })
  )
  vi.stubGlobal('removeEventListener', vi.fn())
  const globalFetch = vi.fn(async () => {
    throw new Error('Unexpected global fetch')
  })
  vi.stubGlobal('fetch', globalFetch)
  const fetch = vi.fn(
    async (
      _input: Parameters<typeof globalThis.fetch>[0],
      init?: RequestInit
    ) => {
      const body = new URLSearchParams(init?.body as URLSearchParams)
      expect(body.get('code')).toBe('owned-code')
      expect(body.get('code_verifier')?.length).toBe(128)
      expect(body.get('redirect_uri')).toBe(`${origin}/callback/dropbox`)
      return Response.json({
        access_token: 'owned-token',
        refresh_token: 'unexpected-refresh-token',
        token_type: 'bearer',
        expires_in: 3600,
        scope: 'files.content.read'
      })
    }
  )
  const provider = new DropboxProvider({
    clientId: 'public-client',
    redirectUri: `${origin}/callback/dropbox`,
    fetch
  })
  const outcome = provider.authenticate().catch((error) => error)
  await vi.waitFor(() => expect(open).toHaveBeenCalledOnce())
  const authorize = new URL((open.mock.calls[0] as unknown as [string])[0])
  // The exchange discards a refresh token, so the flow does not ask for one.
  expect(authorize.searchParams.get('token_access_type')).toBeNull()
  const event = new MessageEvent('message', {
    origin,
    data: {
      type: 'dropbox-auth-callback',
      state: authorize.searchParams.get('state'),
      code: 'owned-code'
    }
  })
  Object.defineProperty(event, 'source', { value: handle })
  listener(event)
  const session = await outcome
  if (session instanceof Error) throw session
  expect(session.accessToken).toBe('owned-token')
  expect(session.refreshToken).toBeUndefined()
  await expect(provider.refreshAuth()).rejects.toThrow(/reconnect Dropbox/i)
  expect(fetch).toHaveBeenCalledOnce()
  expect(globalFetch).not.toHaveBeenCalled()
})
