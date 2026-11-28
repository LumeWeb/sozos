import type * as cloud from '@sozos/cloud'
import { expect, it, vi } from 'vitest'
import {
  account,
  deferred,
  provider,
  scopes,
  token
} from './__fixtures__/fixes'

// `authenticate` opens the consent window; the exchange below stands in for the
// user approving it.
vi.mock('@sozos/cloud', async (original) => ({
  ...(await original<typeof cloud>()),
  openOAuthPopup: vi.fn(async () => 'controlled')
}))

for (const disabled of [undefined, null, 'false', 'true', 0, 1, true])
  it(`rejects missing/malformed/disabled account status ${String(disabled)}`, async () => {
    const p = provider(async () => Response.json({ ...account, disabled }))
    await expect(p.describe('root')).rejects.toThrow(/account|status/i)
  })

for (const mode of ['refresh', 'authenticate'])
  it(`does not let deferred ${mode} A overwrite replacement B or inherit B grants/token`, async () => {
    const gate = deferred<Response>(),
      started = deferred<void>()
    let count = 0
    const p = provider(async (_input, init) => {
      if (++count === 1) {
        started.resolve()
        return gate.promise
      }
      expect(
        new URLSearchParams(init?.body as URLSearchParams).get('refresh_token')
      ).toBe('refresh-B')
      return Response.json({
        access_token: 'after-B',
        token_type: 'bearer',
        expires_in: 3600
      })
    })
    const pending = mode === 'refresh' ? p.refreshAuth() : p.authenticate()
    await started.promise
    p.restoreSession({
      accessToken: 'B',
      refreshToken: 'refresh-B',
      scopes: ['B-only'],
      expiresAt: 2000
    })
    gate.resolve(
      Response.json({
        access_token: 'stale-A',
        token_type: 'bearer',
        expires_in: 3600
      })
    )
    await expect(pending).rejects.toThrow(
      /connection changed.*old response was ignored/i
    )
    expect(await p.refreshAuth()).toMatchObject({
      accessToken: 'after-B',
      refreshToken: 'refresh-B',
      scopes: ['B-only']
    })
  })

const malformed = [
  { access_token: undefined },
  { access_token: null },
  { access_token: 7 },
  { access_token: '' },
  { access_token: ' ' },
  { refresh_token: null },
  { refresh_token: 7 },
  { refresh_token: '' },
  { token_type: undefined },
  { token_type: 'Basic' },
  { token_type: 7 },
  { expires_in: undefined },
  { expires_in: '3600' },
  { expires_in: 0 },
  { expires_in: -1 },
  { expires_in: Number.MAX_VALUE }
]
for (const mode of ['refresh', 'authenticate'])
  for (const patch of malformed)
    it(`validates ${mode} runtime token fields ${JSON.stringify(patch)} without replacing prior session`, async () => {
      let count = 0
      const p = provider(async (_input, init) => {
        if (++count === 1) return Response.json({ ...token, ...patch })
        expect(
          new URLSearchParams(init?.body as URLSearchParams).get(
            'refresh_token'
          )
        ).toBe('refresh-A')
        return Response.json({
          ...token,
          access_token: 'x',
          token_type: 'Bearer'
        })
      })
      await expect(
        mode === 'refresh' ? p.refreshAuth() : p.authenticate()
      ).rejects.toThrow(/token|expiry/i)
      expect((await p.refreshAuth()).accessToken).toBe('x')
    })

it('retains only captured refresh grants/token when fields are omitted', async () => {
  const p = provider(async () =>
    Response.json({
      access_token: 'new',
      expires_in: 3600,
      token_type: 'Bearer'
    })
  )
  expect(await p.refreshAuth()).toMatchObject({
    scopes,
    refreshToken: 'refresh-A'
  })
})

for (const mode of ['refresh', 'authenticate'])
  it(`retains prior session on ${mode} endpoint failure`, async () => {
    let count = 0
    const p = provider(async (_input, init) => {
      if (++count === 1)
        return Response.json({ error: 'controlled failure' }, { status: 400 })
      expect(
        new URLSearchParams(init?.body as URLSearchParams).get('refresh_token')
      ).toBe('refresh-A')
      return Response.json(token)
    })
    await expect(
      mode === 'refresh' ? p.refreshAuth() : p.authenticate()
    ).rejects.toThrow(/400/)
    expect(await p.refreshAuth()).toMatchObject({
      accessToken: 'opaque',
      refreshToken: 'refresh-A'
    })
  })
