import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import type { Mock } from 'vitest'
import { OneDriveProvider, onedrivePlugin } from '..'
import type { FileResource, FolderResource } from '@sozos/contracts'
import {
  jsonResponse,
  createTestSession,
  collectItems
} from '@sozos/cloud/testing'

afterEach(() => {
  resetSync()
  vi.unstubAllGlobals()
})

/** The answer `/me/drive/root` gives: the root item, as Graph reports it. */
function rootResponse(): Response {
  return jsonResponse({
    id: 'root',
    folder: { childCount: 0 },
    parentReference: { driveId: 'drive' }
  })
}

describe('OneDriveProvider', () => {
  let provider: OneDriveProvider
  let fetchMock: Mock<typeof globalThis.fetch>

  beforeEach(() => {
    fetchMock = vi.fn<typeof globalThis.fetch>()
    provider = new OneDriveProvider({
      clientId: 'test-client-id',
      fetch: fetchMock
    })
  })

  it('searches nested files with validated ancestry rather than loaded tree rows', async () => {
    provider.restoreSession(createTestSession())
    const file = {
      id: 'deep',
      name: 'sunflower.mp4',
      parentReference: { id: 'clips' },
      file: { mimeType: 'video/mp4' },
      size: 100,
      lastModifiedDateTime: '2025-01-01T00:00:00Z'
    }
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ value: [file] }))
      .mockResolvedValueOnce(jsonResponse(file))
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'actual-root',
          folder: {},
          parentReference: { driveId: 'drive' }
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'clips',
          name: 'Clips',
          folder: {},
          parentReference: { id: 'actual-root' }
        })
      )
    const found = await collectItems(provider.searchFiles('sunflower'))
    expect(found.map((entry) => entry.path)).toEqual(['/Clips/sunflower.mp4'])
  })

  it('ignores remote search hits before checking local file identity', async () => {
    provider.restoreSession(createTestSession())
    const file = {
      id: 'local',
      name: 'local.txt',
      file: {},
      size: 2,
      parentReference: { id: 'actual-root' }
    }
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          value: [
            { name: 'Personal Vault', remoteItem: { id: 'another-drive' } },
            file
          ]
        })
      )
      .mockResolvedValueOnce(jsonResponse(file))
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'actual-root',
          folder: {},
          parentReference: { driveId: 'drive' }
        })
      )
    expect(
      (await collectItems(provider.searchFiles('local'))).map(
        (entry) => entry.path
      )
    ).toEqual(['/local.txt'])
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('rejects search pagination outside the Graph search endpoint before sending credentials', async () => {
    provider.restoreSession(createTestSession())
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        value: [],
        '@odata.nextLink': 'https://attacker.invalid/collect'
      })
    )
    await expect(
      collectItems(provider.searchFiles('sunflower'))
    ).rejects.toThrow('untrusted page URL')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  describe('listFolder', () => {
    it('refuses to follow a page link outside Graph, which would carry the token with it', async () => {
      provider.restoreSession(createTestSession())
      fetchMock.mockResolvedValueOnce(rootResponse()).mockResolvedValueOnce(
        jsonResponse({
          value: [],
          '@odata.nextLink': 'https://attacker.invalid/steal?page=2'
        })
      )

      await expect(collectItems(provider.listFolder('root'))).rejects.toThrow(
        /untrusted page URL/i
      )
      // The root answer, then one page: the second address was never sent anything.
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(
        fetchMock.mock.calls.map(([input]) => String(input))
      ).not.toContain(expect.stringContaining('attacker.invalid'))
    })

    it('refuses a listing whose page link repeats instead of paging forever', async () => {
      provider.restoreSession(createTestSession())
      const repeated =
        'https://graph.microsoft.com/v1.0/me/drive/items/root/children?page=2'
      fetchMock
        .mockResolvedValueOnce(rootResponse())
        .mockResolvedValueOnce(
          jsonResponse({ value: [], '@odata.nextLink': repeated })
        )
        .mockResolvedValueOnce(
          jsonResponse({ value: [], '@odata.nextLink': repeated })
        )

      await expect(collectItems(provider.listFolder('root'))).rejects.toThrow(
        /cursor did not advance/i
      )
      expect(fetchMock).toHaveBeenCalledTimes(3)
    })

    it('yields items from a single page', async () => {
      provider.restoreSession(createTestSession())

      const items = [
        {
          id: 'file1',
          name: 'doc.txt',
          parentReference: { id: 'root', path: '/drive/root' },
          file: { mimeType: 'text/plain' },
          size: 1024,
          lastModifiedDateTime: '2025-01-15T10:30:00Z'
        },
        {
          id: 'folder1',
          name: 'Documents',
          parentReference: { id: 'root', path: '/drive/root' },
          folder: { childCount: 5 }
        }
      ]

      fetchMock.mockResolvedValueOnce(rootResponse())
      fetchMock.mockResolvedValueOnce(jsonResponse({ value: items }))

      const result = await collectItems(provider.listFolder('root'))

      expect(result).toHaveLength(2)
      const file = result[0] as FileResource
      const folder = result[1] as FolderResource
      expect(file.name).toBe('doc.txt')
      expect(file.mimeType).toBe('text/plain')
      expect(file.size).toBe(1024)
      expect(folder.name).toBe('Documents')
      expect(folder.childCount).toBe(5)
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
      provider.restoreSession(createTestSession())
      fetchMock
        .mockResolvedValueOnce(rootResponse())
        // An empty folder: Graph answered a page and nothing was in it.
        .mockResolvedValueOnce(jsonResponse({ value: [] }))

      await collectItems(provider.listFolder('root'))

      logs.assertLogged({
        category: 'sozos.cloud.onedrive',
        level: 'info',
        properties: { asked: '"root"', pages: '1 page', answered: 0, sent: 0 }
      })
      resetSync()
    })

    it('records the answer Graph gave beside what was read from it', async () => {
      const logs = createLogRecorder()
      configureSync({
        sinks: { logs: logs.sink },
        loggers: [
          { category: ['logtape', 'meta'], sinks: [] },
          { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
        ]
      })
      provider.restoreSession(createTestSession())
      fetchMock.mockResolvedValueOnce(rootResponse()).mockResolvedValueOnce(
        jsonResponse({
          value: [
            {
              id: 'file1',
              name: 'report.txt',
              parentReference: { id: 'root' },
              file: { mimeType: 'text/plain' },
              size: 2048,
              lastModifiedDateTime: '2025-01-15T10:30:00Z'
            }
          ]
        })
      )

      await collectItems(provider.listFolder('root'))
      resetSync()

      // The client records its own request under `.http`; this is the entry's line.
      const answer = logs
        .filter({ category: 'sozos.cloud.onedrive', level: 'debug' })
        .filter((record) => record.properties.source !== undefined)
      expect(answer).toHaveLength(1)
      expect(answer[0]?.properties.source).toContain('name="report.txt"')
      expect(answer[0]?.properties.source).toContain('mimeType="text/plain"')
      expect(answer[0]?.properties.read).toContain('size=2048')
    })

    it('names a OneNote notebook it cannot download instead of listing it as an empty file', async () => {
      provider.restoreSession(createTestSession())

      const items = [
        {
          id: 'notebook1',
          name: 'Research',
          parentReference: { id: 'root' },
          package: { type: 'oneNote' }
        },
        {
          id: 'file1',
          name: 'notes.txt',
          parentReference: { id: 'root' },
          file: { mimeType: 'text/plain' },
          size: 12,
          lastModifiedDateTime: '2025-01-15T10:30:00Z'
        }
      ]
      fetchMock
        .mockResolvedValueOnce(rootResponse())
        .mockResolvedValueOnce(jsonResponse({ value: items }))
      const unsupported: string[] = []

      const result = await collectItems(
        provider.listFolder('root', '', (message) => unsupported.push(message))
      )

      expect(result.map((entry) => entry.name)).toEqual(['notes.txt'])
      expect(unsupported).toEqual([expect.stringContaining('OneNote notebook')])
      expect(unsupported[0]).toContain('Research')
    })

    it('follows @odata.nextLink pagination', async () => {
      provider.restoreSession(createTestSession())

      const page1 = {
        value: [
          {
            id: 'f1',
            name: 'a.txt',
            parentReference: { id: 'root' },
            file: { mimeType: 'text/plain' },
            size: 100,
            lastModifiedDateTime: '2025-01-01T00:00:00Z'
          }
        ],
        '@odata.nextLink':
          'https://graph.microsoft.com/v1.0/me/drive/items/root/children?$skiptoken=abc'
      }

      const page2 = {
        value: [
          {
            id: 'f2',
            name: 'b.txt',
            parentReference: { id: 'root' },
            file: { mimeType: 'text/plain' },
            size: 200,
            lastModifiedDateTime: '2025-01-02T00:00:00Z'
          }
        ]
      }

      fetchMock.mockResolvedValueOnce(rootResponse())
      fetchMock.mockResolvedValueOnce(jsonResponse(page1))
      fetchMock.mockResolvedValueOnce(jsonResponse(page2))

      const result = await collectItems(provider.listFolder('root'))

      expect(result).toHaveLength(2)
      expect((result[0] as FileResource).name).toBe('a.txt')
      expect((result[1] as FileResource).name).toBe('b.txt')
      // The root answer, then one request per page.
      expect(fetchMock).toHaveBeenCalledTimes(3)
    })

    it('throws on API error', async () => {
      provider.restoreSession(createTestSession())

      fetchMock
        .mockResolvedValueOnce(rootResponse())
        .mockResolvedValueOnce(new Response('Forbidden', { status: 403 }))

      await expect(collectItems(provider.listFolder('root'))).rejects.toThrow(
        'OneDrive listFolder failed: 403'
      )
    })

    it('throws when not authenticated', async () => {
      await expect(collectItems(provider.listFolder('root'))).rejects.toThrow(
        'Not authenticated'
      )
    })
  })

  describe('readFile', () => {
    it('downloads via pre-authenticated URL from metadata', async () => {
      provider.restoreSession(createTestSession())

      const metadata = {
        id: 'file1',
        name: 'doc.txt',
        '@microsoft.graph.downloadUrl':
          'https://example.com/download?auth=abc123'
      }

      const downloadBody = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]))
          controller.close()
        }
      })

      fetchMock.mockResolvedValueOnce(jsonResponse(metadata))
      fetchMock.mockResolvedValueOnce(
        new Response(downloadBody, { status: 200 })
      )

      const stream = await provider.readFile('file1')
      expect(stream).toBeInstanceOf(ReadableStream)
      expect(fetchMock).toHaveBeenCalledTimes(2)

      const metaCall = fetchMock.mock.calls[0]!
      const metaRequest = metaCall[0] as Request
      expect(metaRequest.url).toContain('/me/drive/items/file1')
      expect(metaRequest.headers.get('Authorization')).toBe('Bearer test-token')

      const downloadCall = fetchMock.mock.calls[1]!
      expect(downloadCall[0]).toBe('https://example.com/download?auth=abc123')
      expect(downloadCall[1]!.headers).toEqual({})
    })

    it('refuses a document whose revision moved after review, before downloading', async () => {
      provider.restoreSession(createTestSession())
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          id: 'file1',
          name: 'doc.txt',
          eTag: 'etag-after-review',
          '@microsoft.graph.downloadUrl': 'https://example.com/download?auth=x'
        })
      )

      // A same-size edit between the check and the read: the length the
      // destination compares is identical, so only the revision can tell.
      await expect(
        provider.readFile('file1', undefined, undefined, {
          revision: 'etag-at-review'
        })
      ).rejects.toThrow(/changed since review/i)
      // Nothing was downloaded: the refusal happens before the transfer starts.
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('reads when the item still carries the reviewed revision', async () => {
      provider.restoreSession(createTestSession())
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          id: 'file1',
          name: 'doc.txt',
          eTag: 'etag-at-review',
          '@microsoft.graph.downloadUrl': 'https://example.com/download?auth=y'
        })
      )
      fetchMock.mockResolvedValueOnce(
        new Response(new Uint8Array([9, 9]), { status: 200 })
      )

      const stream = await provider.readFile('file1', undefined, undefined, {
        revision: 'etag-at-review'
      })
      expect(stream).toBeInstanceOf(ReadableStream)
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('throws when download URL is missing', async () => {
      provider.restoreSession(createTestSession())

      fetchMock.mockResolvedValueOnce(
        jsonResponse({ id: 'file1', name: 'doc.txt' })
      )

      await expect(provider.readFile('file1')).rejects.toThrow(
        'No download URL available'
      )
    })

    it('sends Range header when range is provided', async () => {
      provider.restoreSession(createTestSession())

      const metadata = {
        id: 'file1',
        name: 'doc.txt',
        '@microsoft.graph.downloadUrl': 'https://example.com/download?auth=abc'
      }

      const downloadBody = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1]))
          controller.close()
        }
      })

      fetchMock.mockResolvedValueOnce(jsonResponse(metadata))
      fetchMock.mockResolvedValueOnce(
        new Response(downloadBody, { status: 206 })
      )

      await provider.readFile('file1', { start: 0, end: 1023 })

      const downloadCall = fetchMock.mock.calls[1]!
      expect((downloadCall[1]!.headers as Record<string, string>).Range).toBe(
        'bytes=0-1023'
      )
    })
  })

  describe('getMetadata', () => {
    it('returns FileResource for a file item', async () => {
      provider.restoreSession(createTestSession())

      const driveItem = {
        id: 'file1',
        name: 'report.pdf',
        parentReference: { id: 'root', path: '/drive/root' },
        file: { mimeType: 'application/pdf', hashes: { sha1Hash: 'abc123' } },
        size: 5000,
        lastModifiedDateTime: '2025-03-10T14:00:00Z'
      }

      fetchMock.mockResolvedValueOnce(jsonResponse(driveItem))

      const result = await provider.getMetadata('file1')
      expect(result.name).toBe('report.pdf')
      expect(result.mimeType).toBe('application/pdf')
      expect(result.hash).toBe('abc123')
      expect(result.size).toBe(5000)
      expect(result.modifiedTime).toBe(
        new Date('2025-03-10T14:00:00Z').getTime()
      )
    })

    it('preserves absent or invalid modification time across inspections', async () => {
      provider.restoreSession(createTestSession())
      for (const lastModifiedDateTime of [undefined, 'not-a-date']) {
        fetchMock.mockResolvedValueOnce(
          jsonResponse({
            id: 'file1',
            name: 'photo.png',
            parentReference: { id: 'root' },
            file: { mimeType: 'image/png' },
            size: 12,
            lastModifiedDateTime
          })
        )
        // oxlint-disable-next-line no-await-in-loop
        expect((await provider.getMetadata('file1')).modifiedTime).toBeNull()
      }
    })

    it('throws when item is a folder', async () => {
      provider.restoreSession(createTestSession())

      const driveItem = {
        id: 'folder1',
        name: 'Documents',
        parentReference: { id: 'root' },
        folder: { childCount: 3 }
      }

      fetchMock.mockResolvedValueOnce(jsonResponse(driveItem))

      await expect(provider.getMetadata('folder1')).rejects.toThrow(
        'is a folder'
      )
    })
  })

  describe('refreshAuth', () => {
    it('exchanges refresh token for new session', async () => {
      provider.restoreSession(createTestSession())

      const tokenResponse = {
        access_token: 'new-access-token',
        refresh_token: 'new-refresh-token',
        expires_in: 3600,
        scope: 'Files.Read User.Read'
      }

      fetchMock.mockResolvedValueOnce(jsonResponse(tokenResponse))

      const result = await provider.refreshAuth()
      expect(result.accessToken).toBe('new-access-token')
      expect(result.refreshToken).toBe('new-refresh-token')
      expect(result.scopes).toEqual(['Files.Read', 'User.Read'])

      const call = fetchMock.mock.calls[0]!
      expect(call[0]).toContain('oauth2/v2.0/token')
      expect(call[1]!.method).toBe('POST')
    })

    it('throws when no refresh token available', async () => {
      // A browser-only session holds an access token and nothing else.
      provider.restoreSession({
        accessToken: 'test-token',
        expiresAt: Date.now() + 3600_000,
        scopes: ['files.read']
      })

      await expect(provider.refreshAuth()).rejects.toThrow('Reconnect OneDrive')
    })

    it('throws when token refresh API fails', async () => {
      provider.restoreSession(createTestSession())

      fetchMock.mockResolvedValueOnce(
        new Response('Invalid grant', { status: 400 })
      )

      await expect(provider.refreshAuth()).rejects.toThrow(
        'Token refresh failed: 400'
      )
    })
  })
})

describe('onedrivePlugin', () => {
  it('creates a OneDriveProvider with valid config', () => {
    const provider = onedrivePlugin.create({ clientId: 'my-app-id' })
    expect(provider).toBeInstanceOf(OneDriveProvider)
    expect(provider.name).toBe('onedrive')
  })

  it('throws when clientId is missing', () => {
    expect(() => onedrivePlugin.create({})).toThrow('requires a "clientId"')
  })

  it('throws when clientId is empty string', () => {
    expect(() => onedrivePlugin.create({ clientId: '' })).toThrow(
      'requires a "clientId"'
    )
  })

  it('passes redirectUri when provided', () => {
    const provider = onedrivePlugin.create({
      clientId: 'my-app-id',
      redirectUri: 'https://myapp.com/callback'
    })
    expect(provider).toBeInstanceOf(OneDriveProvider)
  })

  it('has correct plugin name', () => {
    expect(onedrivePlugin.name).toBe('onedrive')
  })
})

it('uses reviewed ancestry instead of Graph prefixes and preserves both hash observations', async () => {
  const provider = new OneDriveProvider({
    clientId: 'test',
    fetch: vi.fn(async () =>
      jsonResponse({
        value: [
          {
            id: 'f',
            name: 'same.bin',
            parentReference: { id: 'selected', path: '/drive/root:/ignored' },
            size: 1,
            file: { hashes: { sha1Hash: 'RAW1', quickXorHash: 'RAW2' } }
          }
        ]
      })
    )
  })
  provider.restoreSession(createTestSession())
  const items = await collectItems(
    provider.listFolder('selected', 'right/nested')
  )
  expect(items[0]).toMatchObject({
    path: '/right/nested/same.bin',
    checksums: [
      { algorithm: 'sha1', value: 'RAW1', encoding: 'hex' },
      { algorithm: 'quickxor', value: 'RAW2', encoding: 'base64' }
    ]
  })
})

it('binds the authenticated Graph principal, drive and selected folder under existing scopes', async () => {
  const fetchMock = vi.fn(async (input: string | URL | Request) =>
    jsonResponse(
      graphBody(
        [
          ['/me?', { id: 'principal' }],
          [
            '/drive/root?',
            {
              id: 'home-root',
              folder: {},
              parentReference: { driveId: 'drive' }
            }
          ]
        ],
        new Request(input).url,
        { id: 'selected', folder: {}, parentReference: { driveId: 'drive' } }
      )
    )
  )
  const provider = new OneDriveProvider({ clientId: 'test', fetch: fetchMock })
  provider.restoreSession(createTestSession())
  expect(await provider.describe('selected')).toEqual({
    adapter: 'onedrive',
    deployment: 'https://graph.microsoft.com/v1.0',
    principal: 'principal',
    namespace: 'drive',
    root: 'selected'
  })
})

it('rejects a self-referential folder instead of admitting a traversal cycle', async () => {
  const provider = new OneDriveProvider({
    clientId: 'test',
    fetch: vi.fn(async () =>
      jsonResponse({
        value: [
          {
            id: 'selected',
            name: 'again',
            folder: {},
            parentReference: { id: 'outer' }
          }
        ]
      })
    )
  })
  provider.restoreSession(createTestSession())
  await expect(collectItems(provider.listFolder('selected'))).rejects.toThrow(
    'cyclic'
  )
})

it('preserves duplicate basenames in distinct reviewed folders, with no required checksum', async () => {
  let sequence = 0
  const provider = new OneDriveProvider({
    clientId: 'test',
    fetch: vi.fn(async () =>
      jsonResponse({
        value: [
          {
            id: `file-${++sequence}`,
            name: 'same',
            size: 0,
            file: {},
            parentReference: { id: 'listed' }
          }
        ]
      })
    )
  })
  provider.restoreSession(createTestSession())
  expect(
    (await collectItems(provider.listFolder('left', 'left')))[0]?.path
  ).toBe('/left/same')
  expect(
    (await collectItems(provider.listFolder('right', 'right')))[0]?.path
  ).toBe('/right/same')
  const file = (
    await collectItems(provider.listFolder('selected-subroot'))
  )[0] as FileResource
  expect(file.path).toBe('/same')
  expect(file.checksums).toEqual([])
})
for (const fail of ['user', 'drive', 'namespace'])
  it(`refuses absent Graph ${fail} evidence`, async () => {
    const provider = new OneDriveProvider({
      clientId: 'test',
      fetch: vi.fn(async (input) => {
        const url = new Request(input).url
        return jsonResponse(
          graphBody(
            [
              ['/me?', { id: fail === 'user' ? undefined : 'principal' }],
              [
                '/drive/root?',
                {
                  id: 'home-root',
                  folder: {},
                  parentReference: {
                    driveId: fail === 'drive' ? undefined : 'drive'
                  }
                }
              ]
            ],
            url,
            {
              id: 'selected',
              folder: {},
              parentReference: {
                driveId: fail === 'namespace' ? 'other-drive' : 'drive'
              }
            }
          )
        )
      })
    })
    provider.restoreSession(createTestSession())
    await expect(provider.describe('selected')).rejects.toThrow()
  })

it('does not expose malformed Graph identity fields as a usable binding', async () => {
  const provider = new OneDriveProvider({
    clientId: 'test',
    fetch: vi.fn(async (input) =>
      jsonResponse(
        graphBody(
          [
            ['/me?', { id: 7 }],
            [
              '/drive/root?',
              {
                id: 'home-root',
                folder: {},
                parentReference: { driveId: 'drive' }
              }
            ]
          ],
          new Request(input).url,
          { id: 'root', folder: {} }
        )
      )
    )
  })
  provider.restoreSession(createTestSession())
  await expect(provider.describe('root')).rejects.toThrow()
})

it('reconciles the real OneDrive root ID for listing and refreshed file ancestry', async () => {
  const rootId = 'actual-root-id'
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(new Request(input).url)
    if (url.pathname.endsWith('/items/root/children'))
      return jsonResponse({
        value: [
          {
            id: 'vault',
            name: 'Personal Vault',
            remoteItem: { id: 'other-drive-item' }
          },
          {
            id: 'folder',
            name: 'Nature',
            folder: {},
            parentReference: { id: rootId }
          },
          {
            id: 'top',
            name: 'README.md',
            file: {},
            size: 5,
            parentReference: { id: rootId }
          }
        ]
      })
    if (url.pathname.endsWith('/drive/root'))
      return jsonResponse({
        id: rootId,
        folder: {},
        parentReference: { driveId: 'personal-drive' }
      })
    if (url.pathname.endsWith('/items/folder/children'))
      return jsonResponse({
        value: [
          {
            id: 'nested',
            name: 'clip.webm',
            file: {},
            size: 10,
            parentReference: { id: 'folder' }
          }
        ]
      })
    if (url.pathname.endsWith('/items/folder'))
      return jsonResponse({
        id: 'folder',
        name: 'Nature',
        folder: {},
        parentReference: { id: rootId }
      })
    if (url.pathname.endsWith('/items/nested'))
      return jsonResponse({
        id: 'nested',
        name: 'clip.webm',
        file: {},
        size: 10,
        parentReference: { id: 'folder' }
      })
    if (url.pathname.endsWith('/items/top'))
      return jsonResponse({
        id: 'top',
        name: 'README.md',
        file: {},
        size: 5,
        parentReference: { id: rootId }
      })
    throw new Error(`Unexpected Graph request: ${url.pathname}`)
  })
  const provider = new OneDriveProvider({ clientId: 'test', fetch })
  provider.restoreSession(createTestSession())
  const warnings: string[] = []
  const root = await collectItems(
    provider.listFolder('root', '', (message) => warnings.push(message))
  )
  expect(root.map((item) => [item.path, item.parentId])).toEqual([
    ['/Nature', 'root'],
    ['/README.md', 'root']
  ])
  expect(warnings).toHaveLength(0)
  expect(
    (await collectItems(provider.listFolder('folder', 'Nature')))[0]
  ).toMatchObject({
    path: '/Nature/clip.webm',
    parentId: 'folder'
  })
  expect((await provider.getMetadata('top', '', 'root')).path).toBe(
    '/README.md'
  )
  expect((await provider.getMetadata('nested', '', 'root')).path).toBe(
    '/Nature/clip.webm'
  )
  expect(
    fetch.mock.calls.filter(([input]) =>
      new Request(input).url.includes('/drive/root?')
    )
  ).toHaveLength(1)
})

it('rejects a root listing whose parent differs from the verified OneDrive root', async () => {
  const fetch = vi.fn(async (input: string | URL | Request) =>
    jsonResponse(
      new Request(input).url.includes('/drive/root?')
        ? {
            id: 'actual-root-id',
            folder: {},
            parentReference: { driveId: 'personal-drive' }
          }
        : {
            value: [
              {
                id: 'foreign',
                name: 'wrong.txt',
                file: {},
                parentReference: { id: 'other-root' }
              }
            ]
          }
    )
  )
  const provider = new OneDriveProvider({ clientId: 'test', fetch })
  provider.restoreSession(createTestSession())
  await expect(collectItems(provider.listFolder('root'))).rejects.toThrow(
    'unexpected parent'
  )
})

it('derives refreshed Graph ancestry from IDs within the selected root, not saved labels', async () => {
  const provider = new OneDriveProvider({
    clientId: 'test',
    fetch: vi.fn(async (input) =>
      jsonResponse(
        new Request(input).url.includes('/items/f')
          ? { id: 'f', name: 'a', file: {}, parentReference: { id: 'parent' } }
          : {
              id: 'parent',
              name: 'current',
              folder: {},
              parentReference: { id: 'selected' }
            }
      )
    )
  })
  provider.restoreSession(createTestSession())
  expect((await provider.getMetadata('f', 'old-label', 'selected')).path).toBe(
    '/current/a'
  )
})

it('rejects unsupported remote namespace items instead of treating their labels as local files', async () => {
  const provider = new OneDriveProvider({
    clientId: 'test',
    fetch: vi.fn(async () =>
      jsonResponse({
        id: 'remote',
        name: 'outside',
        remoteItem: { id: 'elsewhere' },
        size: 1
      })
    )
  })
  provider.restoreSession(createTestSession())
  await expect(provider.getMetadata('remote')).rejects.toThrow('remote')
})

it('uses explicit root item driveId without the GET-drive endpoint that may auto-provision a drive', async () => {
  const fetch = vi.fn(async (input) => {
    const url = new Request(input).url
    if (url.includes('/me/drive?'))
      throw new Error('Must not use auto-provisioning drive endpoint')
    return jsonResponse(
      graphBody(
        [
          ['/me?', { id: 'principal' }],
          [
            '/drive/root?',
            {
              id: 'root-item',
              folder: {},
              parentReference: { driveId: 'actual-drive' }
            }
          ]
        ],
        url,
        {
          id: 'selected',
          folder: {},
          parentReference: { driveId: 'actual-drive' }
        }
      )
    )
  })
  const provider = new OneDriveProvider({ clientId: 'test', fetch })
  provider.restoreSession(createTestSession())
  expect(await provider.describe('selected')).toMatchObject({
    principal: 'principal',
    namespace: 'actual-drive',
    root: 'selected'
  })
})

for (const remoteFirst of [true, false])
  it(`excludes remote shortcuts without warning or hiding local siblings, remote first=${remoteFirst}`, async () => {
    const remote = {
      id: 'shortcut',
      name: 'Coffre-fort personnel',
      folder: {},
      remoteItem: { id: 'elsewhere' },
      parentReference: { id: 'root' }
    }
    const local = [
      {
        id: 'file',
        name: 'Local.txt',
        file: {},
        size: 1,
        parentReference: { id: 'root' }
      },
      {
        id: 'folder',
        name: 'Local folder',
        folder: {},
        parentReference: { id: 'root' }
      }
    ]
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const provider = new OneDriveProvider({
      clientId: 'test',
      fetch: vi.fn(async (input) => {
        const url = new Request(input).url
        if (url.includes('/me/drive/root?')) return rootResponse()
        return jsonResponse({
          value: remoteFirst ? [remote, ...local] : [...local, remote]
        })
      })
    })
    provider.restoreSession(createTestSession())
    try {
      const unsupported = vi.fn()
      const items = await collectItems(
        provider.listFolder('root', '', unsupported)
      )
      expect(items.map((item) => item.name)).toEqual([
        'Local.txt',
        'Local folder'
      ])
      expect(unsupported).not.toHaveBeenCalled()
      expect(warning).not.toHaveBeenCalled()
    } finally {
      warning.mockRestore()
    }
  })

/** The body of the first route whose fragment appears in the URL, else the fallback. */
function graphBody<T>(
  routes: readonly (readonly [fragment: string, body: T])[],
  url: string,
  fallback: T
): T {
  const hit = routes.find(([fragment]) => url.includes(fragment))
  return hit ? hit[1] : fallback
}

function selectedFields(
  resource: Record<string, unknown>,
  input: string | URL | Request
) {
  const select = new URL(new Request(input).url).searchParams.get('$select')
  return select
    ? Object.fromEntries(
        select
          .split(',')
          .filter((field) => field in resource)
          .map((field) => [field, resource[field]])
      )
    : resource
}
for (const remote of ['root', 'selected', 'ancestor'])
  it(`checks projected remoteItem evidence on ${remote}`, async () => {
    const provider = new OneDriveProvider({
      clientId: 'test',
      fetch: vi.fn(async (input) => {
        const url = new Request(input).url
        const resource = graphBody(
          [
            ['/me?', { id: 'principal' }],
            [
              '/drive/root?',
              {
                id: 'root',
                folder: {},
                parentReference: { driveId: 'drive' },
                ...(remote === 'root' ? { remoteItem: {} } : {})
              }
            ],
            [
              '/items/file',
              {
                id: 'file',
                name: 'a',
                file: {},
                parentReference: { id: 'ancestor' }
              }
            ],
            [
              '/items/ancestor',
              {
                id: 'ancestor',
                name: 'folder',
                folder: {},
                parentReference: { id: 'root', driveId: 'drive' },
                remoteItem: {}
              }
            ]
          ],
          url,
          {
            id: 'selected',
            folder: {},
            parentReference: { driveId: 'drive' },
            ...(remote === 'selected' ? { remoteItem: {} } : {})
          }
        )
        return jsonResponse(selectedFields(resource, input))
      })
    })
    provider.restoreSession(createTestSession())
    if (remote === 'ancestor')
      await expect(provider.getMetadata('file', '', 'root')).rejects.toThrow(
        'supported folder'
      )
    else await expect(provider.describe('selected')).rejects.toThrow('evidence')
  })

it('does not turn an ordinary local path-integrity failure into an unsupported-entry skip', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const provider = new OneDriveProvider({
    clientId: 'test',
    fetch: vi.fn(async (input) => {
      const url = new Request(input).url
      if (url.includes('/me/drive/root?')) return rootResponse()
      return jsonResponse({
        value: [
          {
            id: 'remote',
            name: 'shortcut',
            remoteItem: {},
            parentReference: { id: 'root' }
          },
          {
            id: 'local',
            name: '../bad',
            file: {},
            parentReference: { id: 'root' }
          }
        ]
      })
    })
  })
  provider.restoreSession(createTestSession())
  try {
    await expect(collectItems(provider.listFolder('root'))).rejects.toThrow(
      'ambiguous'
    )
    expect(warning).not.toHaveBeenCalled()
  } finally {
    warning.mockRestore()
  }
})

it('refuses an item the answer gives no parent for', async () => {
  const fetch = vi.fn(async (input) => {
    const url = new Request(input).url
    if (url.includes('/me/drive/root?')) return rootResponse()
    return jsonResponse({
      value: [{ id: 'stray', name: 'Stray.txt', file: {} }]
    })
  })
  const provider = new OneDriveProvider({ clientId: 'test', fetch })
  provider.restoreSession(createTestSession())
  await expect(collectItems(provider.listFolder('root'))).rejects.toThrow(
    'no parent in the response'
  )
})

it('names a file with no parent instead of reporting a cycle', async () => {
  const provider = new OneDriveProvider({
    clientId: 'test',
    fetch: vi.fn(async () =>
      jsonResponse({ id: 'orphan', name: 'Orphan.txt', file: {}, size: 4 })
    )
  })
  provider.restoreSession(createTestSession())
  await expect(provider.getMetadata('orphan', '', 'root')).rejects.toThrow(
    'no parent in the response'
  )
})

it('refuses a root listing whose child names a parent that is not the root', async () => {
  const fetch = vi.fn(async (input) => {
    const url = new Request(input).url
    if (url.includes('/me/drive/root?'))
      return jsonResponse({
        id: 'real-root',
        folder: {},
        parentReference: { driveId: 'drive' }
      })
    return jsonResponse({
      value: [
        {
          id: 'stray',
          name: 'Stray.txt',
          file: {},
          // The value a missing parent used to be defaulted to.
          parentReference: { id: 'root' }
        }
      ]
    })
  })
  const provider = new OneDriveProvider({ clientId: 'test', fetch })
  provider.restoreSession(createTestSession())
  await expect(collectItems(provider.listFolder('root'))).rejects.toThrow(
    'unexpected parent'
  )
})

it('describes the root child that reports the root id it was given', async () => {
  const fetch = vi.fn(async (input) => {
    const url = new Request(input).url
    if (url.includes('/me/drive/root?'))
      return jsonResponse({
        id: 'real-root',
        folder: {},
        parentReference: { driveId: 'drive' }
      })
    return jsonResponse({
      value: [
        {
          id: 'file',
          name: 'Root.txt',
          file: {},
          size: 1,
          parentReference: { id: 'real-root' }
        }
      ]
    })
  })
  const provider = new OneDriveProvider({ clientId: 'test', fetch })
  provider.restoreSession(createTestSession())
  const [entry] = await collectItems(provider.listFolder('root'))
  expect(entry).toMatchObject({
    id: 'file',
    path: '/Root.txt',
    parentId: 'root'
  })
})

it('reads a folder once for the hits a search resolves in it', async () => {
  let folderReads = 0
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = new Request(input).url
    if (url.includes('/me/drive/root?'))
      return jsonResponse({
        id: 'real-root',
        folder: {},
        parentReference: { driveId: 'drive' }
      })
    if (url.includes('/search('))
      return jsonResponse({
        value: [
          { id: 'a', name: 'a.txt', file: {}, size: 1 },
          { id: 'b', name: 'b.txt', file: {}, size: 1 }
        ]
      })
    if (url.includes('/items/clips?')) {
      folderReads += 1
      return jsonResponse({
        id: 'clips',
        name: 'clips',
        folder: {},
        parentReference: { id: 'real-root' }
      })
    }
    if (url.endsWith('/items/a') || url.endsWith('/items/b'))
      return jsonResponse({
        id: url.endsWith('/items/a') ? 'a' : 'b',
        name: url.endsWith('/items/a') ? 'a.txt' : 'b.txt',
        file: {},
        size: 1,
        parentReference: { id: 'clips' }
      })
    throw new Error(`Unexpected request: ${url}`)
  })
  const provider = new OneDriveProvider({ clientId: 'test', fetch })
  provider.restoreSession(createTestSession())
  const found = await collectItems(provider.searchFiles('txt'))
  expect(found.map((entry) => entry.path)).toEqual([
    '/clips/a.txt',
    '/clips/b.txt'
  ])
  expect(folderReads).toBe(1)
})

it('names itself in the category its requests are logged under', async () => {
  const logs = createLogRecorder()
  configureSync({
    sinks: { recorder: logs.sink },
    loggers: [
      { category: ['logtape', 'meta'], sinks: [] },
      { category: ['sozos'], lowestLevel: 'debug', sinks: ['recorder'] }
    ]
  })
  const fetchMock = vi.fn<typeof globalThis.fetch>()
  const provider = new OneDriveProvider({
    clientId: 'test-client-id',
    fetch: fetchMock
  })
  provider.restoreSession(createTestSession())
  fetchMock
    .mockResolvedValueOnce(rootResponse())
    .mockResolvedValueOnce(jsonResponse({ value: [] }))

  await collectItems(provider.listFolder('root'))

  logs.assertLogged({
    category: 'sozos.cloud.onedrive.http',
    level: 'debug'
  })
  expect(logs.filter({ category: /^sozos\.cloud\.http$/ })).toHaveLength(0)
})
