import { expect, it } from 'vitest'
import { collectItems } from '@sozos/cloud/testing'
import { account, provider, scopes, token } from './__fixtures__/fixes'

for (const grant of [
  undefined,
  'files.metadata.read files.content.read',
  null,
  7,
  scopes,
  scopes.join(' ') + '\t'
])
  it(`refresh grant evidence controls resource retries ${JSON.stringify(grant)}`, async () => {
    let reads = 0,
      refreshes = 0
    const p = provider(async (input, init) => {
      const r = new Request(input, init)
      if (r.url.endsWith('/users/get_current_account'))
        return Response.json(account)
      if (r.url.endsWith('/oauth2/token')) {
        refreshes++
        return Response.json({ ...token, scope: grant })
      }
      reads++
      return reads === 1
        ? Response.json({}, { status: 401 })
        : Response.json({ entries: [], cursor: 'end', has_more: false })
    })
    if (grant === undefined) await collectItems(p.listFolder('root'))
    else
      await expect(collectItems(p.listFolder('root'))).rejects.toThrow(
        /consent/
      )
    expect(refreshes).toBe(1)
    expect(reads).toBe(grant === undefined ? 2 : 1)
  })

it('terminates a second resource 401 without recursive refresh', async () => {
  let reads = 0,
    refreshes = 0
  const p = provider(async (input, init) => {
    const r = new Request(input, init)
    if (r.url.endsWith('/users/get_current_account'))
      return Response.json(account)
    if (r.url.endsWith('/oauth2/token')) {
      refreshes++
      return Response.json(token)
    }
    reads++
    return Response.json({}, { status: 401 })
  })
  // The refusal outlived the renewal, so it is the session that is gone and not the
  // folder that was asked about: the caller stops instead of trying every file.
  await expect(collectItems(p.listFolder('root'))).rejects.toMatchObject({
    name: 'SourceUnavailable',
    status: 401
  })
  expect(reads).toBe(2)
  expect(refreshes).toBe(1)
})
