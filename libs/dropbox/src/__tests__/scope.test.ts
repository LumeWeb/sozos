import { expect, it, vi } from 'vitest'
import { openOAuthPopup } from '@sozos/cloud'
import type * as cloud from '@sozos/cloud'
import { DropboxProvider } from '..'
vi.mock('@sozos/cloud', async (importOriginal) => ({
  ...(await importOriginal<typeof cloud>()),
  openOAuthPopup: vi.fn(async () => 'controlled-code')
}))
for (const complete of [true, false])
  it(`requests exactly approved read-only consent and honors actual granted scopes, complete=${complete}`, async () => {
    const scopes = [
      'files.metadata.read',
      'files.content.read',
      ...(complete ? ['account_info.read'] : [])
    ]
    const fetch = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init)
        expect(request.url).toBe('https://api.dropboxapi.com/oauth2/token')
        expect(request.headers.get('Dropbox-API-Path-Root')).toBeNull()
        const form = new URLSearchParams(await request.text())
        expect(form.get('code')).toBe('controlled-code')
        expect(form.get('code_verifier')!.length).toBeGreaterThan(40)
        return Response.json({
          access_token: 'synthetic',
          refresh_token: 'synthetic-refresh',
          expires_in: 3600,
          token_type: 'bearer',
          scope: scopes.join(' ')
        })
      }
    )
    const provider = new DropboxProvider({
      clientId: 'test',
      redirectUri: 'https://example.invalid/callback/dropbox',
      fetch
    })
    expect((await provider.authenticate()).scopes).toEqual(scopes)
    const call = vi.mocked(openOAuthPopup).mock.calls.at(-1)!
    const url = new URL(call[1])
    expect(url.searchParams.get('scope')).toBe(
      'files.metadata.read files.content.read account_info.read'
    )
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('state')).toBeTruthy()
    if (!complete) {
      await expect(provider.describe('root')).rejects.toThrow('consent again')
      expect(fetch).toHaveBeenCalledTimes(1)
    }
  })

for (const grant of [undefined, null, 17, ['account_info.read']])
  it('does not turn missing/malformed granted scope evidence into requested scopes', async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        access_token: 'synthetic',
        token_type: 'bearer',
        expires_in: 3600,
        scope: grant
      })
    )
    const provider = new DropboxProvider({
      clientId: 'test',
      redirectUri: 'https://example.invalid/callback/dropbox',
      fetch
    })
    expect((await provider.authenticate()).scopes).toEqual([])
    await expect(provider.describe('root')).rejects.toThrow('consent again')
    expect(fetch).toHaveBeenCalledTimes(1)
  })
