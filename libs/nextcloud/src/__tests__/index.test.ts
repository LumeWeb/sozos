import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { collectItems } from '@sozos/cloud/testing'
import { SourceUnavailable } from '@sozos/cloud'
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

afterEach(() => {
  resetSync()
})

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
        // An inspection follows a redirect: a path that became a folder answers with one.
        expect(init?.redirect).toBe(
          init?.method === 'PROPFIND' ? 'follow' : 'error'
        )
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
    // A refused credential and a server error are the source answering about itself,
    // which is the failure a review stops on.
    await expect(bad.authenticate()).rejects.toMatchObject({
      name: 'SourceUnavailable',
      status: 401
    })
    await expect(bad.authenticate()).rejects.toThrow('app password')
    await expect(bad.describe('root')).rejects.toThrow('Connect')
    const cors = provider(
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      })
    )
    await expect(cors.authenticate()).rejects.toMatchObject({
      name: 'SourceUnavailable',
      status: 0
    })
    // A 403 is this account being refused one path, not the account being refused:
    // copying the rest survives it, so it is not the failure a review stops on.
    // One file's slow read aborts with a DOMException named TimeoutError, which is not
    // the source being gone and keeps its own name.
    const slow = provider(
      vi.fn(async () => {
        throw new DOMException('The operation timed out.', 'TimeoutError')
      })
    )
    const timeout = await slow.authenticate().then(
      () => 'connected',
      (error: Error) => error
    )
    expect(timeout).not.toBeInstanceOf(SourceUnavailable)
    expect((timeout as Error).name).toBe('TimeoutError')
    const forbidden = provider(
      vi.fn(async () => new Response(null, { status: 403 }))
    )
    const refusal = await forbidden.authenticate().catch((error) => error)
    expect(refusal).not.toBeInstanceOf(SourceUnavailable)
    expect(refusal.message).toMatch(/will not let this account read that path/)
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

  it('records the network failure whose cause the advice replaces', async () => {
    const logs = createLogRecorder()
    configureSync({
      sinks: { logs: logs.sink },
      loggers: [
        { category: ['logtape', 'meta'], sinks: [] },
        { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
      ]
    })
    const blocked = provider(
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      })
    )

    await expect(blocked.authenticate()).rejects.toThrow(/stock Nextcloud/i)

    expect(logs.filter({ level: 'warning' })).toHaveLength(1)
    // The advice is a guess between CORS and an offline browser; the record keeps
    // the evidence the guess was made from.
    logs.assertLogged({
      category: 'sozos.cloud.nextcloud',
      level: 'warning',
      message: /Failed to fetch/
    })
    // The record is about the failure, not about the request that carried it: the
    // app password and the Basic header built from it are in neither spelling.
    const written = JSON.stringify(logs.records)
    expect(written).not.toContain('app-secret')
    expect(written).not.toContain(btoa('alice:app-secret'))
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

  it('says what the listing was asked for and what came back', async () => {
    const logs = createLogRecorder()
    configureSync({
      sinks: { logs: logs.sink },
      loggers: [
        { category: ['logtape', 'meta'], sinks: [] },
        { category: ['sozos'], lowestLevel: 'info', sinks: ['logs'] }
      ]
    })
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        new Headers(init?.headers).get('Depth') === '0'
          ? listing(rootRow())
          : // One answer, holding the folder itself and nothing else: an empty folder.
            listing(rootRow())
    )
    const source = await ready(fetch)

    await collectItems(source.listFolder('root'))

    logs.assertLogged({
      category: 'sozos.cloud.nextcloud',
      level: 'info',
      properties: {
        asked: '"/"',
        pages: '1 page',
        answered: 1,
        sent: 0
      }
    })
    resetSync()
  })

  it('records the answer the DAV listing gave beside what was read from it', async () => {
    const logs = createLogRecorder()
    configureSync({
      sinks: { logs: logs.sink },
      loggers: [
        { category: ['logtape', 'meta'], sinks: [] },
        { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
      ]
    })
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        new Headers(init?.headers).get('Depth') === '0'
          ? listing(rootRow())
          : listing(
              rootRow(),
              entry(`${root}README%20notes.txt`, '102', { size: '4' })
            )
    )
    await collectItems((await ready(fetch)).listFolder('root'))
    resetSync()

    const answer = logs
      .filter({ category: 'sozos.cloud.nextcloud', level: 'debug' })
      .filter((record) => record.properties.source !== undefined)
    expect(answer).toHaveLength(1)
    // The DAV answer names the child by path; the name on the screen is read off it.
    expect(answer[0]?.properties.source).toContain('path="/README notes.txt"')
    expect(answer[0]?.properties.read).toContain('name="README notes.txt"')
    expect(answer[0]?.properties.read).toContain('size=4')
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
          // The download refuses redirects; only the inspection follows one.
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
      rangeSource.readFile('123:/photo.jpg', { start: 0, end: 1 }, undefined, {
        revision: '"revision-1"'
      })
    ).rejects.toThrow('partial')
  })
})

it('exposes a configurable source plugin without embedding a server URL or password', () => {
  expect(nextcloudPlugin.name).toBe('nextcloud')
  expect(() => nextcloudPlugin.create({})).toThrow('server URL')
})

it('refuses a file whose revision differs from the one review recorded', async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'GET') throw new Error('Must not download')
    if (requestUrl(input).endsWith('photo.jpg'))
      return listing(
        entry(`${root}photo.jpg`, '123', { etag: '&quot;r2&quot;' })
      )
    return listing(rootRow())
  })
  const source = await ready(fetch)
  await expect(
    source.readFile('123:/photo.jpg', undefined, undefined, {
      revision: '"r1"'
    })
  ).rejects.toThrow('changed')
  expect(fetch.mock.calls.some(([, init]) => init?.method === 'GET')).toBe(
    false
  )
})

it('stops inspecting when the caller cancels, without waiting for the server', async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'GET') throw new Error('Must not download')
    const url = requestUrl(input)
    if (!url.endsWith('photo.jpg')) return listing(rootRow())
    const signal = init?.signal
    return new Promise<Response>((_, reject) => {
      if (signal?.aborted) reject(signal.reason)
      else signal?.addEventListener('abort', () => reject(signal.reason))
    })
  })
  const source = await ready(fetch)
  const controller = new AbortController()
  const outcome = source
    .readFile('123:/photo.jpg', undefined, controller.signal, { revision: 'r' })
    .then(
      () => 'downloaded',
      (error: Error) => error.message
    )
  controller.abort()
  expect(await outcome).not.toBe('downloaded')
}, 1000)

it('closes the body of a response it refuses', async () => {
  const cancelled = vi.fn()
  const body = () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(4))
      },
      cancel: cancelled
    })
  const refusals: Array<[string, (init?: RequestInit) => Response]> = [
    [
      'download',
      (init) =>
        init?.method === 'GET'
          ? new Response(body(), { status: 500 })
          : listing(entry(`${root}photo.jpg`, '123'))
    ],
    [
      'partial',
      (init) =>
        init?.method === 'GET'
          ? new Response(body(), {
              status: 206,
              // The range asked for is 0-1; a header that names another one is a
              // source that ignored it.
              headers: { 'Content-Range': 'bytes 5-6/9' }
            })
          : listing(entry(`${root}photo.jpg`, '123'))
    ],
    ['inspection', () => new Response(body(), { status: 500 })]
  ]
  // One refusal per case, each with its own source, and serial: the three share
  // the recorder whose count is read per case, so they cannot overlap.
  for (const [reason, refuse] of refusals) {
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).endsWith('photo.jpg')
        ? refuse(init)
        : listing(rootRow())
    )
    // oxlint-disable-next-line no-await-in-loop -- one case at a time
    const source = await ready(fetch)
    const read = source
      .readFile(
        '123:/photo.jpg',
        reason === 'partial' ? { start: 0, end: 1 } : undefined,
        undefined,
        { revision: '"revision-1"' }
      )
      .then(
        () => 'downloaded',
        () => 'refused'
      )
    // oxlint-disable-next-line no-await-in-loop -- the same case, read out
    const outcome = await read
    expect(outcome, reason).toBe('refused')
    expect(cancelled.mock.calls.length, reason).toBeGreaterThan(0)
    cancelled.mockClear()
  }
})

it('reads a sample when review never recorded a revision', async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'GET') {
      expect(new Headers(init.headers).get('If-Match')).toBe('"revision-1"')
      return new Response(Uint8Array.of(1, 2), {
        status: 206,
        headers: { 'Content-Range': 'bytes 0-1/4' }
      })
    }
    if (requestUrl(input).endsWith('photo.jpg'))
      return listing(entry(`${root}photo.jpg`, '123'))
    return listing(rootRow())
  })
  const source = await ready(fetch)
  const sample = await source.readFile('123:/photo.jpg', { start: 0, end: 1 })
  expect([...new Uint8Array(await new Response(sample).arrayBuffer())]).toEqual(
    [1, 2]
  )
})

it('reports a file that became a folder as a changed source, not a blocked request', async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input)
    if (!url.endsWith('photo.jpg')) return listing(rootRow())
    // The path is now a collection, so the server answers with a redirect.
    if (init?.method === 'PROPFIND' && init.redirect === 'follow')
      return listing(entry(`${root}photo.jpg/`, '123', { folder: true }))
    throw new TypeError('Failed to fetch')
  })
  const source = await ready(fetch)
  await expect(
    source.readFile('123:/photo.jpg', undefined, undefined, {
      revision: '"revision-1"'
    })
  ).rejects.toThrow('changed')
})

it('refuses an id described under a directory it does not name', async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = requestUrl(input)
    if (url.endsWith('photo.jpg'))
      return listing(entry(`${root}photos/photo.jpg`, '123'))
    if (url.includes('/photos/'))
      return listing(entry(`${root}photos/`, '9', { folder: true }))
    return listing(rootRow())
  })
  const source = await ready(fetch)
  await expect(
    source.getMetadata('123:/photos/photo.jpg', 'Other')
  ).rejects.toThrow('changed')
})

it('describes a nested file from its id alone', async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = requestUrl(input)
    if (url.endsWith('photo.jpg'))
      return listing(entry(`${root}photos/photo.jpg`, '123'))
    if (url.includes('/photos/'))
      return listing(entry(`${root}photos/`, '9', { folder: true }))
    return listing(rootRow())
  })
  const source = await ready(fetch)
  const metadata = await source.getMetadata('123:/photos/photo.jpg')
  expect(metadata.path).toBe('/photos/photo.jpg')
  expect(metadata.parentId).toBe('9:/photos')
})
