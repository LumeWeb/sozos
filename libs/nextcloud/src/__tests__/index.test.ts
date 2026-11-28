import { describe, expect, it, vi } from 'vitest'
import { collectItems } from '@sozos/cloud/testing'
import { NextcloudProvider, nextcloudPlugin } from '..'

const base = 'https://cloud.example.test/subpath'
const root = '/subpath/remote.php/dav/files/alice/'

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

function entry(
  href: string,
  id: string,
  options: {
    folder?: boolean
    name?: string
    size?: string
    etag?: string
    status?: number
  } = {}
) {
  const props = `<oc:fileid>${id}</oc:fileid><oc:id>${id}instance123</oc:id><d:resourcetype>${options.folder ? '<d:collection/>' : ''}</d:resourcetype><d:getetag>${options.etag ?? '&quot;revision-1&quot;'}</d:getetag>${options.folder ? '' : `<d:getcontentlength>${options.size ?? '4'}</d:getcontentlength><d:getcontenttype>text/plain</d:getcontenttype><d:getlastmodified>Wed, 20 Jul 2022 05:12:23 GMT</d:getlastmodified>`}`
  return `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 ${options.status ?? 200} OK</d:status></d:propstat></d:response>`
}
function listing(...rows: string[]) {
  return new Response(
    `<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">${rows.join('')}</d:multistatus>`,
    { status: 207 }
  )
}
const rootRow = () => entry(root, '100', { folder: true })
function provider(fetch: typeof globalThis.fetch) {
  return new NextcloudProvider({
    serverUrl: base,
    username: 'alice',
    appPassword: 'app-secret',
    fetch
  })
}
async function ready(fetch: typeof globalThis.fetch) {
  const source = provider(fetch)
  await source.authenticate()
  return source
}

describe('Nextcloud browser WebDAV source', () => {
  it('rejects non-HTTPS and URL-embedded credentials before sending an app password', () => {
    for (const serverUrl of [
      'http://cloud.example.test',
      'https://alice:secret@cloud.example.test',
      'https://cloud.example.test/?q=secret',
      'https://cloud.example.test/#fragment'
    ]) {
      expect(
        () =>
          new NextcloudProvider({
            serverUrl,
            username: 'alice',
            appPassword: 'app-secret'
          })
      ).toThrow()
    }
  })

  it('authenticates through a bounded DAV root check and binds the server and root file ID, not the password', async () => {
    const fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(requestUrl(input)).toBe(`https://cloud.example.test${root}`)
        expect(init?.method).toBe('PROPFIND')
        expect(init?.redirect).toBe('error')
        expect(init?.credentials).toBe('omit')
        expect(new Headers(init?.headers).get('Authorization')).toBe(
          'Basic YWxpY2U6YXBwLXNlY3JldA=='
        )
        expect(new Headers(init?.headers).get('Depth')).toBe('0')
        return listing(rootRow())
      }
    )
    const source = await ready(fetch)
    const session = await source.refreshAuth()
    expect(session.accessToken).not.toContain('app-secret')
    expect(session.accessToken).not.toContain('YWxpY2U6')
    expect(await source.describe('root')).toEqual({
      adapter: 'nextcloud',
      deployment: base,
      principal: 'alice',
      namespace: '100instance123',
      root: 'root'
    })
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(JSON.stringify(await source.describe('root'))).not.toContain(
      'app-secret'
    )
  })

  it('does not connect after bad credentials, broken CORS, or a mismatched DAV root', async () => {
    const bad = provider(vi.fn(async () => new Response(null, { status: 401 })))
    await expect(bad.authenticate()).rejects.toThrow('app password')
    await expect(bad.describe('root')).rejects.toThrow('Connect')
    const cors = provider(
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      })
    )
    await expect(cors.authenticate()).rejects.toThrow(
      'WebDAV endpoint from your browser'
    )
    const foreign = provider(
      vi.fn(async () =>
        listing(
          entry('/subpath/remote.php/dav/files/bob/', '500', { folder: true })
        )
      )
    )
    await expect(foreign.authenticate()).rejects.toThrow('root')
  })

  it('explains that a blocked cross-origin request needs admin setup on the server', async () => {
    // Stock Nextcloud sends no cross-origin headers, so the browser rejects every
    // DAV request with an opaque TypeError before this code sees a response.
    const blocked = provider(
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      })
    )
    const failure = await blocked.authenticate().then(
      () => null,
      (cause: unknown) => cause as Error
    )
    expect(failure?.message).toMatch(/stock Nextcloud/i)
    expect(failure?.message).toMatch(/WebAppPassword|proxy rule/i)
    expect(failure?.message).toMatch(/admin/i)
    expect(failure?.message).not.toMatch(/app-secret/)
  })

  it('refuses a root with no globally unique DAV identity', async () => {
    const withoutGlobalId = rootRow().replace(
      '<oc:id>100instance123</oc:id>',
      ''
    )
    await expect(
      provider(vi.fn(async () => listing(withoutGlobalId))).authenticate()
    ).rejects.toThrow('identity')
  })

  it('bounds DAV listings before parsing them', async () => {
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        new Headers(init?.headers).get('Depth') === '0'
          ? listing(rootRow())
          : new Response('x'.repeat(4 * 1024 * 1024 + 1), { status: 207 })
    )
    const source = await ready(fetch)
    await expect(collectItems(source.listFolder('root'))).rejects.toThrow(
      'inspection limit'
    )
  })

  it('lists immediate children with validated paths, file IDs, and revisions, skipping only the folder itself', async () => {
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        new Headers(init?.headers).get('Depth') === '0'
          ? listing(rootRow())
          : listing(
              rootRow(),
              entry(`${root}Nature/`, '101', { folder: true }),
              entry(`${root}README%20notes.txt`, '102', { size: '4' })
            )
    )
    const source = await ready(fetch)
    expect(await collectItems(source.listFolder('root'))).toEqual([
      { id: '101:/Nature', parentId: 'root', name: 'Nature', path: '/Nature' },
      expect.objectContaining({
        id: '102:/README notes.txt',
        parentId: 'root',
        name: 'README notes.txt',
        path: '/README notes.txt',
        size: 4,
        revision: '"revision-1"',
        mimeType: 'text/plain'
      })
    ])
    expect(source.capabilities.supportsRangeRequests).toBe(false)
  })

  it('rejects conflicting self rows rather than quietly excluding one', async () => {
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        new Headers(init?.headers).get('Depth') === '0'
          ? listing(rootRow())
          : listing(rootRow(), entry(root, '999', { folder: true }))
    )
    await expect(
      collectItems((await ready(fetch)).listFolder('root'))
    ).rejects.toThrow('identity')
  })

  it('refuses foreign, duplicate, nested and malformed DAV children before selection', async () => {
    for (const bad of [
      entry('/subpath/remote.php/dav/files/bob/private.txt', '3'),
      entry(`${root}nested/file.txt`, '3'),
      entry(`${root}%2e%2e%2foutside.txt`, '3'),
      entry(
        'https://evil.example.test/remote.php/dav/files/alice/file.txt',
        '3'
      ),
      entry(`${root}outside.txt`, '3', { status: 404 })
    ]) {
      const fetch = vi.fn(
        async (_input: RequestInfo | URL, init?: RequestInit) =>
          new Headers(init?.headers).get('Depth') === '0'
            ? listing(rootRow())
            : listing(rootRow(), bad)
      )
      // oxlint-disable-next-line no-await-in-loop
      const source = await ready(fetch)
      // oxlint-disable-next-line no-await-in-loop
      await expect(collectItems(source.listFolder('root'))).rejects.toThrow()
    }
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        new Headers(init?.headers).get('Depth') === '0'
          ? listing(rootRow())
          : listing(
              rootRow(),
              entry(`${root}same.txt`, '3'),
              entry(`${root}same.txt`, '3')
            )
    )
    await expect(
      collectItems((await ready(fetch)).listFolder('root'))
    ).rejects.toThrow('ambiguous')
  })

  it('uses canonical folder URLs when verifying nested parent identity', async () => {
    const fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (requestUrl(input).endsWith('/Nature/photo.jpg'))
          return listing(entry(`${root}Nature/photo.jpg`, '123'))
        if (requestUrl(input).endsWith('/Nature/'))
          return listing(entry(`${root}Nature/`, '101', { folder: true }))
        if (requestUrl(input).endsWith('/Nature'))
          return new Response(null, { status: 301 })
        if (new Headers(init?.headers).get('Depth') === '0')
          return listing(rootRow())
        throw new Error('Unexpected DAV path')
      }
    )
    const source = await ready(fetch)
    expect(
      await source.getMetadata('123:/Nature/photo.jpg', 'Nature', 'root')
    ).toMatchObject({
      parentId: '101:/Nature',
      path: '/Nature/photo.jpg'
    })
  })

  it('re-inspects the saved file ID and path, rejecting replacement or unrelated selection roots', async () => {
    const source = await ready(
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (
          new Headers(init?.headers).get('Depth') === '0' &&
          requestUrl(input).endsWith('photo.jpg')
        )
          return listing(entry(`${root}photo.jpg`, 'other'))
        return listing(rootRow())
      })
    )
    await expect(
      source.getMetadata('123:/photo.jpg', '', 'root')
    ).rejects.toThrow('identity')
    await expect(
      source.getMetadata('123:/photo.jpg', '', 'other-root')
    ).rejects.toThrow('root')
    await expect(source.getMetadata('123:/../photo.jpg')).rejects.toThrow()
  })

  it('does not download a path whose DAV file ID changed after listing', async () => {
    const fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'GET')
          throw new Error('Must not read a replaced file')
        if (requestUrl(input).endsWith('photo.jpg'))
          return listing(entry(`${root}photo.jpg`, '999'))
        return new Headers(init?.headers).get('Depth') === '1'
          ? listing(rootRow(), entry(`${root}photo.jpg`, '123'))
          : listing(rootRow())
      }
    )
    const source = await ready(fetch)
    expect((await collectItems(source.listFolder('root')))[0]?.id).toBe(
      '123:/photo.jpg'
    )
    await expect(source.readFile('123:/photo.jpg')).rejects.toThrow('changed')
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'GET')).toBe(
      false
    )
  })

  it('reads only the reviewed revision, refuses ignored ranges and leaves the body streaming', async () => {
    const fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'GET') {
          expect(requestUrl(input)).toBe(
            `https://cloud.example.test${root}photo.jpg`
          )
          expect(new Headers(init.headers).get('If-Match')).toBe('"revision-1"')
          expect(init.redirect).toBe('error')
          return new Response(Uint8Array.from([1, 2, 3, 4]))
        }
        if (requestUrl(input).endsWith('photo.jpg'))
          return listing(entry(`${root}photo.jpg`, '123'))
        return listing(rootRow())
      }
    )
    const source = await ready(fetch)
    const file = await source.getMetadata('123:/photo.jpg', '', 'root')
    expect(file.id).toBe('123:/photo.jpg')
    expect([
      ...new Uint8Array(
        await new Response(await source.readFile(file.id)).arrayBuffer()
      )
    ]).toEqual([1, 2, 3, 4])
    const rangeFetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'GET')
          return new Response(Uint8Array.of(1, 2, 3, 4), { status: 200 })
        if (requestUrl(input).endsWith('photo.jpg'))
          return listing(entry(`${root}photo.jpg`, '123'))
        return listing(rootRow())
      }
    )
    const rangeSource = await ready(rangeFetch)
    await expect(
      rangeSource.readFile('123:/photo.jpg', { start: 0, end: 1 })
    ).rejects.toThrow('partial')
  })
})

it('exposes a configurable source plugin without embedding a server URL or password', () => {
  expect(nextcloudPlugin.name).toBe('nextcloud')
  expect(() => nextcloudPlugin.create({})).toThrow('server URL')
})
