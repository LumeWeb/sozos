import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SourceUnavailable } from '@sozos/cloud'
import { KoofrProvider, koofrPlugin } from '..'

const base = 'https://app.koofr.net'
const user = { id: 'user-123', email: 'alice@example.test' }
const mounts = {
  mounts: [
    { id: 'primary-123', isPrimary: true, online: true },
    { id: 'shared-456', isPrimary: false, online: true }
  ]
}
const file = {
  name: 'photo.jpg',
  type: 'file',
  size: 4,
  modified: 1658293943000,
  contentType: 'image/jpeg',
  hash: 'example-hash'
}
const folder = {
  name: 'Pictures',
  type: 'dir',
  size: 0,
  modified: 1658293943000,
  contentType: ''
}
const urlOf = (input: RequestInfo | URL) => {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}
function responses(input: RequestInfo | URL, init?: RequestInit): Response {
  const url = new URL(urlOf(input))
  expect(url.origin).toBe(base)
  expect(init?.method).toBe('GET')
  expect(init?.credentials).toBe('omit')
  // Only the content endpoint is a redirect to storage; everything else refuses one.
  expect(init?.redirect).toBe(
    url.pathname.endsWith('/files/get') ? 'follow' : 'error'
  )
  expect(new Headers(init?.headers).get('Authorization')).toBe(
    'Basic YWxpY2VAZXhhbXBsZS50ZXN0OmFwcC1wYXNz'
  )
  if (url.pathname === '/api/v2.1/user') return json(user)
  if (url.pathname === '/api/v2.1/mounts') return json(mounts)
  if (url.pathname.endsWith('/files/list'))
    return json({ files: [folder, file] })
  if (url.pathname.endsWith('/files/info')) return json(file)
  if (url.pathname.endsWith('/files/get'))
    return new Response(Uint8Array.of(1, 2, 3, 4))
  throw new Error(`Unexpected request: ${url.pathname}`)
}
function provider(fetch: typeof globalThis.fetch) {
  return new KoofrProvider({
    email: user.email,
    appPassword: 'app-pass',
    fetch
  })
}
async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const all: T[] = []
  for await (const item of items) all.push(item)
  return all
}

afterEach(() => {
  resetSync()
})

function collectLogs() {
  const logs = createLogRecorder()
  configureSync({
    sinks: { logs: logs.sink },
    loggers: [
      { category: ['logtape', 'meta'], sinks: [] },
      { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
    ]
  })
  return logs
}

describe('Koofr browser source', () => {
  it('rejects missing app credentials without making a request', () => {
    expect(() => koofrPlugin.create({ email: user.email })).toThrow(
      'app password'
    )
    expect(() =>
      koofrPlugin.create({ email: 'bad/name', appPassword: 'secret' })
    ).toThrow('email')
  })

  it('connects only to the primary mount and keeps app credentials out of the session and binding', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      responses(input, init)
    )
    const source = provider(fetch)
    const session = await source.authenticate()
    expect(session.accessToken).not.toContain('app-pass')
    expect(await source.describe('root')).toEqual({
      adapter: 'koofr',
      deployment: base,
      principal: user.id,
      namespace: 'primary-123',
      root: 'root'
    })
    expect(JSON.stringify(session)).not.toContain('app-pass')
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('records the mount a connection settled on, and how many it chose between', async () => {
    const logs = collectLogs()
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      responses(input, init)
    )
    await provider(fetch).authenticate()

    expect(logs.records).toHaveLength(1)
    logs.assertLogged({
      category: 'sozos.cloud.koofr',
      level: 'info',
      properties: { mounts: 2, primary: 'primary-123' }
    })
  })

  it('records why a primary mount could not be chosen, not only that it failed', async () => {
    const logs = collectLogs()
    const twoPrimaries = {
      mounts: [
        { id: 'primary-123', isPrimary: true, online: true },
        { id: 'primary-456', isPrimary: true, online: true }
      ]
    }
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(urlOf(input))
      if (url.pathname === '/api/v2.1/user') return json(user)
      if (url.pathname === '/api/v2.1/mounts') return json(twoPrimaries)
      throw new Error(`Unexpected request: ${url.pathname}`)
    }) as unknown as typeof globalThis.fetch

    await expect(provider(fetch).authenticate()).rejects.toThrow(
      /primary storage is unavailable/i
    )

    expect(logs.records).toHaveLength(1)
    logs.assertLogged({
      category: 'sozos.cloud.koofr',
      level: 'warning',
      properties: { mounts: 2, primaries: 2 }
    })
  })

  it('lists folders and files under primary storage without making any provider writes', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      responses(input, init)
    )
    const source = provider(fetch)
    await source.authenticate()
    const entries = await collect(source.listFolder('root'))
    expect(entries).toEqual([
      {
        id: 'primary-123:/Pictures',
        name: 'Pictures',
        path: '/Pictures',
        parentId: 'root'
      },
      expect.objectContaining({
        id: 'primary-123:/photo.jpg',
        name: 'photo.jpg',
        path: '/photo.jpg',
        size: 4,
        revision: '1658293943000:4:example-hash'
      })
    ])
    expect(fetch.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(
      true
    )
    expect(
      fetch.mock.calls.some(([input]) => urlOf(input).includes('shared-456'))
    ).toBe(false)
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
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      responses(input, init)
    )
    const source = provider(fetch)
    await source.authenticate()

    await collect(source.listFolder('root'))
    resetSync()

    logs.assertLogged({
      category: 'sozos.cloud.koofr',
      level: 'info',
      properties: { asked: '"/"', pages: '1 page', answered: 2, sent: 2 }
    })
  })

  it('records the answer Koofr gave beside what was read from it', async () => {
    const logs = createLogRecorder()
    configureSync({
      sinks: { logs: logs.sink },
      loggers: [
        { category: ['logtape', 'meta'], sinks: [] },
        { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
      ]
    })
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      responses(input, init)
    )
    const source = provider(fetch)
    await source.authenticate()
    await collect(source.listFolder('root'))
    resetSync()

    const answer = logs
      .filter({ category: 'sozos.cloud.koofr', level: 'debug' })
      .filter((record) => record.properties.source !== undefined)
    const photo = answer.find((record) =>
      String(record.properties.source).includes('photo.jpg')
    )
    expect(photo?.properties.source).toContain('type="file"')
    expect(photo?.properties.read).toContain('name="photo.jpg"')
  })

  it('rechecks file details then returns a browser stream', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      responses(input, init)
    )
    const source = provider(fetch)
    await source.authenticate()
    const metadata = await source.getMetadata(
      'primary-123:/photo.jpg',
      '',
      'root'
    )
    expect(metadata).toMatchObject({
      name: 'photo.jpg',
      parentId: 'root',
      size: 4
    })
    const stream = await source.readFile(metadata.id)
    expect([
      ...new Uint8Array(await new Response(stream).arrayBuffer())
    ]).toEqual([1, 2, 3, 4])
    expect(
      fetch.mock.calls.filter(([input]) => urlOf(input).includes('/files/info'))
    ).toHaveLength(2)
    expect(
      fetch.mock.calls.filter(([input]) => urlOf(input).includes('/files/get'))
    ).toHaveLength(1)
  })

  it('rejects a changed primary mount rather than reusing an old binding', async () => {
    let identityReads = 0
    const fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (
          new URL(urlOf(input)).pathname === '/api/v2.1/mounts' &&
          ++identityReads > 1
        )
          return json({
            mounts: [{ id: 'different-primary', isPrimary: true, online: true }]
          })
        return responses(input, init)
      }
    )
    const source = provider(fetch)
    await source.authenticate()
    await expect(source.describe('root')).rejects.toThrow('changed')
  })

  it('rejects foreign mount IDs and changed metadata before requesting file bytes', async () => {
    const fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (new URL(urlOf(input)).pathname.endsWith('/files/info'))
          return json({ ...file, name: 'replaced.jpg' })
        return responses(input, init)
      }
    )
    const source = provider(fetch)
    await source.authenticate()
    await expect(source.readFile('shared-456:/photo.jpg')).rejects.toThrow(
      'outside'
    )
    await expect(source.readFile('primary-123:/photo.jpg')).rejects.toThrow(
      'changed'
    )
    expect(
      fetch.mock.calls.some(([input]) =>
        new URL(urlOf(input)).pathname.endsWith('/files/get')
      )
    ).toBe(false)
  })

  it('keeps a slow file’s own timeout as that file’s answer', async () => {
    // Reviewing one file arms `AbortSignal.timeout`, whose abort reason is a
    // DOMException named TimeoutError — not ky's class, which is the only thing that
    // means the provider never answered. Reading it as the source being gone would hide
    // one slow file behind a connection message.
    const fetch = vi.fn(async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError')
    })
    const refusal = await provider(fetch)
      .authenticate()
      .then(
        () => 'connected',
        (error: Error) => error
      )
    expect(refusal).not.toBeInstanceOf(SourceUnavailable)
    expect((refusal as Error).name).toBe('TimeoutError')
  })

  it('closes the body of a response it refuses', async () => {
    // A refusal here throws instead of returning, so nobody downstream can read or
    // cancel that body: the stream would hold its connection for every refused listing
    // and every refused file read in a review.
    const cancelled: string[] = []
    for (const status of [401, 403, 500]) {
      const fetch = vi.fn(
        async () =>
          new Response(
            new ReadableStream({
              cancel() {
                cancelled.push(String(status))
              }
            }),
            { status }
          )
      )
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time, sharing the recorder above
      const refused = await provider(fetch)
        .authenticate()
        .then(
          () => 'connected',
          (error: Error) => error.message
        )
      expect(refused, String(status)).toMatch(/Koofr/)
    }
    expect(cancelled).toEqual(['401', '403', '500'])
  })

  it('fails connection on refused credentials and listings with ambiguous or escaping names', async () => {
    const denied = provider(vi.fn(async () => json({}, 401)))
    // A refused credential is about the account rather than about one file, which is
    // the failure a review stops on instead of recording it against every file.
    await expect(denied.authenticate()).rejects.toMatchObject({
      name: 'SourceUnavailable',
      status: 401
    })
    await expect(denied.authenticate()).rejects.toThrow('app password')
    // A 403 is this account being refused one path, which copying the rest survives,
    // so it is not the failure a review stops on.
    const forbidden = provider(vi.fn(async () => json({}, 403)))
    const refusal = await forbidden.authenticate().catch((error) => error)
    expect(refusal).not.toBeInstanceOf(SourceUnavailable)
    expect(refusal.message).toMatch(/will not let this account read that path/)
    await expect(denied.describe('root')).rejects.toThrow('Connect')
    for (const name of ['../outside', 'duplicate']) {
      const bad = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          if (new URL(urlOf(input)).pathname.endsWith('/files/list'))
            return json({
              files:
                name === 'duplicate'
                  ? [
                      { ...file, name },
                      { ...file, name }
                    ]
                  : [{ ...file, name }]
            })
          return responses(input, init)
        }
      )
      const source = provider(bad)
      // oxlint-disable-next-line no-await-in-loop
      await source.authenticate()
      // oxlint-disable-next-line no-await-in-loop
      await expect(collect(source.listFolder('root'))).rejects.toThrow()
    }
  })
})

it('describes a nested file from its id alone', async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    responses(input, init)
  )
  const source = provider(fetch)
  await source.authenticate()
  const metadata = await source.getMetadata('primary-123:/photos/photo.jpg')
  expect(metadata.path).toBe('/photos/photo.jpg')
  expect(metadata.parentId).toBe('primary-123:/photos')
})

it('refuses a file whose revision differs from the one review recorded', async () => {
  let reads = 0
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (urlOf(input).includes('/files/get')) reads += 1
    return responses(input, init)
  })
  const source = provider(fetch)
  await source.authenticate()
  const metadata = await source.getMetadata(
    'primary-123:/photo.jpg',
    '',
    'root'
  )
  await expect(
    source.readFile(metadata.id, undefined, undefined, { revision: 'stale' })
  ).rejects.toThrow('changed')
  expect(reads).toBe(0)
  await expect(
    source.readFile(metadata.id, undefined, undefined, {
      revision: metadata.revision
    })
  ).resolves.toBeInstanceOf(ReadableStream)
})
