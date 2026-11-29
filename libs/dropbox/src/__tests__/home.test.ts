import { expect, it, vi } from 'vitest'
import { DropboxProvider } from '..'
import { collectItems } from '@sozos/cloud/testing'

const scopes = [
  'files.metadata.read',
  'files.content.read',
  'account_info.read'
]
function folder(id: string, path: string) {
  return {
    '.tag': 'folder',
    id,
    name: path.split('/').at(-1)!,
    path_display: path,
    path_lower: path.toLowerCase()
  }
}
function file(id: string, path: string) {
  return {
    '.tag': 'file',
    id,
    name: path.split('/').at(-1)!,
    path_display: path,
    path_lower: path.toLowerCase(),
    size: 3,
    server_modified: '2020-01-01T00:00:00Z',
    client_modified: '2020-01-01T00:00:00Z',
    rev: 'RawRev',
    content_hash: 'RawDropboxDigest'
  }
}
function fixture() {
  const state = {
    account: {
      disabled: false,
      account_id: 'dbid:reader',
      root_info: {
        '.tag': 'team',
        home_namespace_id: 'home-ns',
        root_namespace_id: 'team-ns'
      }
    } as unknown,
    accountStatus: 200,
    contentStatus: 200,
    pathMismatch: false,
    pathVariant: '',
    pages: false
  }
  const resources = new Map<string, Record<string, unknown>>([
    ['id:selected', folder('id:selected', '/Selected')],
    ['id:sub', folder('id:sub', '/Selected/Nested')],
    ['id:file', file('id:file', '/Selected/Nested/same.bin')],
    ['id:other', folder('id:other', '/Other')]
  ])
  const requests: Request[] = []
  const downloads = vi.fn()
  const fetch = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init)
      requests.push(request.clone())
      expect(request.headers.get('Authorization')).toBe('Bearer synthetic')
      const endpoint = new URL(request.url).pathname
      if (endpoint.endsWith('/users/get_current_account')) {
        expect(request.headers.get('Dropbox-API-Path-Root')).toBeNull()
        return Response.json(state.account, { status: state.accountStatus })
      }
      expect(request.headers.get('Dropbox-API-Path-Root')).toBe(
        JSON.stringify({ '.tag': 'home' })
      )
      if (state.contentStatus !== 200)
        return Response.json(
          { error_summary: 'no_permission' },
          { status: state.contentStatus }
        )
      if (endpoint.endsWith('/files/download')) {
        expect(new URL(request.url).search).toBe('')
        expect(
          resources.has(
            JSON.parse(request.headers.get('Dropbox-API-Arg')!).path
          )
        ).toBe(true)
        downloads()
        return new Response(Uint8Array.of(1, 2, 3))
      }
      const args = (await request.json()) as { path?: string; cursor?: string }
      const found =
        resources.get(args.path ?? '') ??
        [...resources.values()].find((r) => r.path_lower === args.path)
      if (
        endpoint.endsWith('/files/get_metadata') &&
        found?.['.tag'] === 'file' &&
        args.path?.startsWith('/') &&
        state.pathVariant
      )
        return Response.json(
          state.pathVariant === 'version'
            ? { ...found, rev: 'later-revision', size: 4 }
            : {
                ...found,
                name: 'Same.bin',
                path_display: '/Selected/Nested/Same.bin'
              }
        )
      if (endpoint.endsWith('/files/get_metadata'))
        return found
          ? Response.json(
              state.pathMismatch && args.path?.startsWith('/')
                ? { ...found, id: 'id:different-home-entry' }
                : found
            )
          : Response.json({ error_summary: 'path/not_found' }, { status: 409 })
      if (endpoint.endsWith('/files/list_folder/continue'))
        return Response.json({ entries: [], cursor: 'end', has_more: false })
      if (endpoint.endsWith('/files/list_folder')) {
        const parent = args.path === '' ? '' : found?.path_lower
        const entries = [...resources.values()].filter(
          (r) =>
            String(r.path_lower).slice(
              0,
              String(r.path_lower).lastIndexOf('/')
            ) === parent
        )
        return Response.json({
          entries,
          cursor: state.pages ? 'next' : 'end',
          has_more: state.pages
        })
      }
      throw new Error(`Unexpected controlled endpoint ${endpoint}`)
    }
  )
  const provider = new DropboxProvider({
    clientId: 'test',
    redirectUri: 'https://example.invalid/callback/dropbox',
    fetch
  })
  provider.restoreSession({
    accessToken: 'synthetic',
    scopes,
    expiresAt: 9999999999999
  })
  return { provider, state, resources, requests, fetch, downloads }
}
it('binds authenticated account and HOME (not team root), resolves selected IDs, and roots all actual reads', async () => {
  const f = fixture()
  expect(await f.provider.describe('root')).toEqual({
    adapter: 'dropbox',
    deployment: 'https://api.dropboxapi.com/2',
    principal: 'dbid:reader',
    namespace: 'home-ns',
    root: 'root'
  })
  expect((await f.provider.describe('id:selected')).root).toBe('id:selected')
  const entries = await collectItems(f.provider.listFolder('id:sub', 'Nested'))
  expect(entries[0]).toMatchObject({
    id: 'id:file',
    path: '/Nested/same.bin',
    parentId: 'id:sub',
    revision: 'RawRev',
    checksums: [
      {
        algorithm: 'dropbox_content_hash',
        value: 'RawDropboxDigest',
        encoding: 'hex'
      }
    ]
  })
  expect(
    await f.provider.getMetadata(
      'id:file',
      'stale labels ignored',
      'id:selected'
    )
  ).toMatchObject({ path: '/Nested/same.bin', parentId: 'id:sub' })
  expect([
    ...new Uint8Array(
      await new Response(await f.provider.readFile('id:file')).arrayBuffer()
    )
  ]).toEqual([1, 2, 3])
  expect(f.downloads).toHaveBeenCalledTimes(1)
})
for (const change of ['account', 'home'])
  it(`rejects changed ${change} authority before any subsequent content read`, async () => {
    const f = fixture()
    await f.provider.describe('root')
    f.state.account = {
      disabled: false,
      account_id: change === 'account' ? 'dbid:other' : 'dbid:reader',
      root_info: {
        '.tag': 'team',
        home_namespace_id: change === 'home' ? 'new-home' : 'home-ns',
        root_namespace_id: 'team-ns'
      }
    }
    const before = f.requests.filter((r) =>
      new URL(r.url).pathname.includes('/files/')
    ).length
    await expect(collectItems(f.provider.listFolder('root'))).rejects.toThrow(
      /changed|reconnect/i
    )
    expect(
      f.requests.filter((r) => new URL(r.url).pathname.includes('/files/'))
    ).toHaveLength(before)
  })
it('ignores irrelevant team-root changes but never falls back when HOME reads are denied', async () => {
  const f = fixture()
  await f.provider.describe('root')
  f.state.account = {
    disabled: false,
    account_id: 'dbid:reader',
    root_info: {
      '.tag': 'team',
      home_namespace_id: 'home-ns',
      root_namespace_id: 'different-team'
    }
  }
  expect((await f.provider.describe('root')).namespace).toBe('home-ns')
  f.state.contentStatus = 422
  await expect(collectItems(f.provider.listFolder('root'))).rejects.toThrow(
    /home folder.*won't switch to another folder/i
  )
  expect(
    f.requests
      .filter((r) => r.headers.has('Dropbox-API-Path-Root'))
      .every(
        (r) => r.headers.get('Dropbox-API-Path-Root') === '{".tag":"home"}'
      )
  ).toBe(true)
})
for (const account of [
  { disabled: false, account_id: 'reader' },
  {
    disabled: false,
    account_id: 7,
    root_info: {
      '.tag': 'user',
      home_namespace_id: 'home',
      root_namespace_id: 'home'
    }
  },
  {
    disabled: false,
    account_id: 'reader',
    root_info: { '.tag': 'user', root_namespace_id: 'root' }
  },
  {
    disabled: false,
    account_id: 'reader',
    root_info: {
      '.tag': 'future',
      home_namespace_id: 'home',
      root_namespace_id: 'root'
    }
  }
])
  it('returns no usable binding on malformed account/root information', async () => {
    const f = fixture()
    f.state.account = account
    await expect(f.provider.describe('root')).rejects.toThrow()
    expect(f.requests.some((r) => r.url.includes('/files/'))).toBe(false)
  })
it('requires approved token scopes and fails account revocation without content calls', async () => {
  const f = fixture()
  f.provider.restoreSession({
    accessToken: 'synthetic',
    scopes: ['files.metadata.read', 'files.content.read'],
    expiresAt: 1
  })
  await expect(f.provider.describe('root')).rejects.toThrow(
    /account_info.read.*consent|consent.*account_info.read/i
  )
  expect(f.fetch).not.toHaveBeenCalled()
  f.provider.restoreSession({ accessToken: 'synthetic', scopes, expiresAt: 1 })
  f.state.accountStatus = 403
  await expect(f.provider.describe('root')).rejects.toThrow(
    /reconnect|consent/i
  )
  expect(f.requests.some((r) => r.url.includes('/files/'))).toBe(false)
})
it('stops a short-lived session on 401 without replaying the Dropbox read', async () => {
  const f = fixture()
  await f.provider.describe('root')
  f.state.contentStatus = 401
  await expect(collectItems(f.provider.listFolder('root'))).rejects.toThrow(
    /reconnect Dropbox/i
  )
  expect(
    f.requests.filter((request) => request.url.endsWith('/files/list_folder'))
  ).toHaveLength(1)
  expect(
    f.requests.some((request) => request.url.endsWith('/oauth2/token'))
  ).toBe(false)
})
it('rebuilds current parent/name ancestry and refuses paths outside the reviewed subtree', async () => {
  const f = fixture()
  const first = await f.provider.getMetadata('id:file', '', 'id:selected')
  f.resources.set('id:sub', folder('id:sub', '/Selected/Renamed'))
  f.resources.set('id:file', file('id:file', '/Selected/Renamed/same.bin'))
  expect(
    (await f.provider.getMetadata('id:file', 'Nested', 'id:selected')).path
  ).toBe('/Renamed/same.bin')
  expect(first.path).toBe('/Nested/same.bin')
  f.resources.set('id:file', file('id:file', '/Other/same.bin'))
  await expect(
    f.provider.getMetadata('id:file', 'Nested', 'id:selected')
  ).rejects.toThrow(/outside/)
})
for (const field of ['path_lower', 'path_display'])
  it(`refuses missing ${field} evidence rather than inventing paths`, async () => {
    const f = fixture()
    f.resources.set('id:file', {
      ...file('id:file', '/Selected/Nested/same.bin'),
      [field]: null
    })
    await expect(f.provider.getMetadata('id:file', '', 'root')).rejects.toThrow(
      /path/i
    )
    expect(f.downloads).not.toHaveBeenCalled()
  })
it('keeps HOME-root aliases, optional checksums and raw revisions without percent-decoding', async () => {
  const f = fixture()
  f.resources.clear()
  const raw = file('id:file', '/100%20.bin')
  delete (raw as Partial<typeof raw>).content_hash
  f.resources.set('id:file', raw)
  const entries = await collectItems(f.provider.listFolder(''))
  expect(entries[0]).toMatchObject({
    path: '/100%20.bin',
    parentId: 'root',
    revision: 'RawRev'
  })
  expect(
    'checksums' in entries[0]! ? entries[0]!.checksums : undefined
  ).toBeUndefined()
})

it('rejects ID-only entries whose canonical path resolves to a different HOME object', async () => {
  const f = fixture()
  f.state.pathMismatch = true
  await expect(f.provider.describe('id:selected')).rejects.toThrow(
    /outside|ambiguous/
  )
  await expect(f.provider.getMetadata('id:file', '', 'root')).rejects.toThrow(
    /outside|ambiguous/
  )
  expect(f.downloads).not.toHaveBeenCalled()
})
it('supports selected-root path/ID aliases and personal-account HOME without selecting team root', async () => {
  const f = fixture()
  f.state.account = {
    disabled: false,
    account_id: 'dbid:reader',
    root_info: {
      '.tag': 'user',
      home_namespace_id: 'home-ns',
      root_namespace_id: 'home-ns'
    }
  }
  expect((await f.provider.describe('/selected')).root).toBe('id:selected')
  expect((await f.provider.describe('')).root).toBe('root')
  await expect(f.provider.describe('id:file')).rejects.toThrow('not a folder')
  await expect(
    f.provider.getMetadata('id:file', '', 'id:other')
  ).rejects.toThrow('outside')
})
it('reports direct parent-ID changes even if the parent display name/path did not change', async () => {
  const f = fixture()
  expect(
    (await f.provider.getMetadata('id:file', '', 'id:selected')).parentId
  ).toBe('id:sub')
  f.resources.delete('id:sub')
  f.resources.set('id:new-parent', folder('id:new-parent', '/Selected/Nested'))
  expect(
    (await f.provider.getMetadata('id:file', '', 'id:selected')).parentId
  ).toBe('id:new-parent')
})
it('encodes header JSON as ASCII and keeps bearer credentials out of download URLs', async () => {
  const f = fixture()
  f.resources.clear()
  f.resources.set('id:ü', file('id:ü', '/名前.bin'))
  await f.provider.readFile('id:ü')
  const request = f.requests.find((r) => r.url.endsWith('/files/download'))!
  expect(JSON.parse(request.headers.get('Dropbox-API-Arg')!)).toEqual({
    path: 'id:ü'
  })
  expect(request.headers.get('Dropbox-API-Arg')!).not.toMatch(/[^ -~]/)
  expect(request.url).not.toContain('synthetic')
})

it('uses the later HOME path observation rather than silently returning an older ID observation', async () => {
  const f = fixture()
  f.state.pathVariant = 'version'
  expect(await f.provider.getMetadata('id:file', '', 'root')).toMatchObject({
    revision: 'later-revision',
    size: 4
  })
})
it('rejects observed name/casing inconsistencies between ID and HOME path observations', async () => {
  const f = fixture()
  f.state.pathVariant = 'case'
  await expect(f.provider.getMetadata('id:file', '', 'root')).rejects.toThrow(
    /ambiguous/
  )
})
it('treats documented null content_hash as unavailable, not a fabricated qualified checksum', async () => {
  const f = fixture()
  f.resources.set('id:file', {
    ...file('id:file', '/Selected/Nested/same.bin'),
    content_hash: null
  })
  const current = await f.provider.getMetadata('id:file', '', 'id:selected')
  expect(current.hash).toBeUndefined()
  expect(current.checksums).toBeUndefined()
})
it('revalidates refreshed identity before retrying any HOME read under replacement credentials', async () => {
  const list = vi.fn()
  let account = 'dbid:first'
  const fetch = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const r = new Request(input, init)
      if (r.url.endsWith('/oauth2/token')) {
        expect(r.headers.get('Dropbox-API-Path-Root')).toBeNull()
        account = 'dbid:different'
        return Response.json({
          access_token: 'replacement',
          token_type: 'bearer',
          expires_in: 3600,
          scope: scopes.join(' ')
        })
      }
      if (r.url.endsWith('/users/get_current_account'))
        return Response.json({
          disabled: false,
          account_id: account,
          root_info: {
            '.tag': 'user',
            home_namespace_id: 'home',
            root_namespace_id: 'home'
          }
        })
      expect(r.url).toBe('https://api.dropboxapi.com/2/files/list_folder')
      list()
      return Response.json({}, { status: 401 })
    }
  )
  const p = new DropboxProvider({
    clientId: 'test',
    redirectUri: 'https://example.invalid/callback/dropbox',
    fetch
  })
  p.restoreSession({
    accessToken: 'initial',
    refreshToken: 'refresh',
    scopes,
    expiresAt: 1
  })
  await p.describe('root')
  await expect(collectItems(p.listFolder('root'))).rejects.toThrow(/changed/)
  expect(list).toHaveBeenCalledTimes(1)
})

it('keeps continuation reads explicitly HOME-rooted and revalidates account authority between pages', async () => {
  const f = fixture()
  f.state.pages = true
  await collectItems(f.provider.listFolder('root'))
  expect(
    f.requests.filter((r) => r.url.endsWith('/files/list_folder/continue'))
  ).toHaveLength(1)
  expect(
    f.requests.filter((r) => r.url.endsWith('/users/get_current_account'))
  ).toHaveLength(2)
})

it('does not let an older account response attest replacement credentials while verification is pending', async () => {
  let release!: () => void, notify!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const started = new Promise<void>((resolve) => {
    notify = resolve
  })
  const files = vi.fn()
  const fetch = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const r = new Request(input, init)
      if (r.url.endsWith('/users/get_current_account')) {
        notify()
        await gate
        return Response.json({
          disabled: false,
          account_id: 'dbid:first',
          root_info: {
            '.tag': 'user',
            home_namespace_id: 'first-home',
            root_namespace_id: 'first-home'
          }
        })
      }
      files()
      return Response.json({ entries: [], cursor: 'end', has_more: false })
    }
  )
  const p = new DropboxProvider({
    clientId: 'test',
    redirectUri: 'https://example.invalid/callback/dropbox',
    fetch
  })
  p.restoreSession({ accessToken: 'first', scopes, expiresAt: 1 })
  const work = collectItems(p.listFolder('root'))
  await started
  p.restoreSession({ accessToken: 'replacement', scopes, expiresAt: 1 })
  release()
  await expect(work).rejects.toThrow(/connection changed/i)
  expect(files).not.toHaveBeenCalled()
})
it('keeps a provider instance bound to its observed account/HOME across explicit token replacement', async () => {
  let account = 'dbid:first'
  const fetch = vi.fn(async () =>
    Response.json({
      disabled: false,
      account_id: account,
      root_info: {
        '.tag': 'user',
        home_namespace_id: 'home',
        root_namespace_id: 'home'
      }
    })
  )
  const p = new DropboxProvider({
    clientId: 'test',
    redirectUri: 'https://example.invalid/callback/dropbox',
    fetch
  })
  p.restoreSession({ accessToken: 'first', scopes, expiresAt: 1 })
  await p.describe('root')
  account = 'dbid:replacement'
  p.restoreSession({ accessToken: 'replacement', scopes, expiresAt: 1 })
  await expect(p.describe('root')).rejects.toThrow(/changed/i)
})
it('does not issue another ancestry read with unverified credentials swapped after the first metadata response', async () => {
  const metadataReads: string[] = []
  const p = new DropboxProvider({
    clientId: 'test',
    redirectUri: 'https://example.invalid/callback/dropbox',
    fetch: async (input, init) => {
      const r = new Request(input, init)
      if (r.url.endsWith('/users/get_current_account'))
        return Response.json({
          disabled: false,
          account_id: 'dbid:first',
          root_info: {
            '.tag': 'user',
            home_namespace_id: 'home',
            root_namespace_id: 'home'
          }
        })
      metadataReads.push(r.headers.get('Authorization')!)
      p.restoreSession({ accessToken: 'replacement', scopes, expiresAt: 1 })
      return Response.json(file('id:shared', '/same.bin'))
    }
  })
  p.restoreSession({ accessToken: 'first', scopes, expiresAt: 1 })
  await expect(p.getMetadata('id:shared', '', 'root')).rejects.toThrow(
    /connection changed/i
  )
  expect(metadataReads).toEqual(['Bearer first'])
})

it('uses actual ancestor names despite unreliable display-ancestor casing', async () => {
  const f = fixture()
  f.resources.set('id:file', {
    ...file('id:file', '/Selected/Nested/same.bin'),
    path_display: '/sELECTED/nESTED/same.bin'
  })
  f.resources.set('id:sub', {
    ...folder('id:sub', '/Selected/Nested'),
    path_display: '/sELECTED/Nested'
  })
  expect(
    await f.provider.getMetadata('id:file', 'stale', 'id:selected')
  ).toMatchObject({ path: '/Nested/same.bin', parentId: 'id:sub' })
})
it('rejects a repeated ancestor ID rather than accepting a cyclic parent', async () => {
  const f = fixture()
  f.resources.set('id:sub', folder('id:file', '/Selected/Nested'))
  await expect(f.provider.getMetadata('id:file', '', 'root')).rejects.toThrow(
    /cyclic|ambiguous/
  )
})
