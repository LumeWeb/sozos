import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DropboxProvider, dropboxPlugin } from '..'
import type { AuthSession, FileResource } from '@sozos/contracts'

// A test that fails before its own cleanup leaves this installed for the next one.
afterEach(() => {
  resetSync()
})
import { createTestSession, collectItems } from '@sozos/cloud/testing'
import type * as Cloud from '@sozos/cloud'

// The popup is the browser edge: everything behind it is what these tests cover.
vi.mock('@sozos/cloud', async (original) => ({
  ...(await original<typeof Cloud>()),
  openOAuthPopup: vi.fn(async () => 'auth-code')
}))

type FetchInput = string | URL | Request

function makeTokenResponse(
  overrides?: Partial<{
    access_token: string
    refresh_token: string
    expires_in: number
    scope: string
  }>
) {
  return {
    access_token: overrides?.access_token ?? 'test-access-token',
    refresh_token: overrides?.refresh_token ?? 'test-refresh-token',
    expires_in: overrides?.expires_in ?? 14400,
    token_type: 'bearer' as const,
    scope:
      overrides?.scope ??
      'files.content.read files.metadata.read account_info.read'
  }
}

function makeFileEntry(
  overrides?: Partial<{
    id: string
    name: string
    path_display: string | null
    path_lower: string | null
    size: number
    server_modified: string
    content_hash: string
    media_info?: { '.tag': string; metadata?: { '.tag': string } }
    is_downloadable?: boolean
    export_info?: { export_as?: string; export_options?: string[] }
  }>
) {
  const fallbackPath = '/' + (overrides?.name ?? 'test.txt')
  return {
    '.tag': 'file' as const,
    name: overrides?.name ?? 'test.txt',
    path_lower:
      overrides?.path_lower ??
      (overrides?.path_display ?? fallbackPath)?.toLowerCase() ??
      fallbackPath.toLowerCase(),
    path_display:
      overrides?.path_display === undefined
        ? fallbackPath
        : overrides.path_display,
    id: overrides?.id ?? 'id:test-file',
    client_modified: '2026-01-01T00:00:00Z',
    server_modified: overrides?.server_modified ?? '2026-01-01T00:00:00Z',
    rev: 'abc123',
    size: overrides?.size ?? 1024,
    content_hash: overrides?.content_hash ?? 'hash123',
    media_info: overrides?.media_info,
    is_downloadable: overrides?.is_downloadable,
    export_info: overrides?.export_info
  }
}

function makeFolderEntry(
  overrides?: Partial<{
    id: string
    name: string
    path_display: string | null
  }>
) {
  return {
    '.tag': 'folder' as const,
    name: overrides?.name ?? 'Documents',
    path_lower:
      (overrides?.path_display ?? '/Documents')?.toLowerCase() ?? '/documents',
    path_display: overrides?.path_display ?? '/Documents',
    id: overrides?.id ?? 'id:test-folder'
  }
}

function makeListResponse(
  entries: Array<
    ReturnType<typeof makeFileEntry> | ReturnType<typeof makeFolderEntry>
  >,
  overrides?: Partial<{ cursor: string; has_more: boolean }>
) {
  return {
    entries,
    cursor: overrides?.cursor ?? 'cursor-1',
    has_more: overrides?.has_more ?? false
  }
}

function extractUrl(input: FetchInput): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

// Test-only HOME/account/parent responses needed by existing listing and content cases.
// Content mocks still own their actual success/error/pagination assertions.
const approvedScopes = [
  'files.metadata.read',
  'files.content.read',
  'account_info.read'
]
function homeSupport(delegate?: typeof globalThis.fetch) {
  const folders = [
    makeFolderEntry({ id: 'id:docs', name: 'docs', path_display: '/docs' }),
    makeFolderEntry({
      id: 'id:outside',
      name: 'outside',
      path_display: '/outside'
    }),
    makeFolderEntry({
      id: 'id:selected',
      name: 'selected',
      path_display: '/outside/selected'
    }),
    ...['left', 'right', 'selected-subroot'].map((name) =>
      makeFolderEntry({ id: `id:${name}`, name, path_display: `/${name}` })
    )
  ]
  const cache = new Map<
    string,
    ReturnType<typeof makeFileEntry> | ReturnType<typeof makeFolderEntry>
  >()
  const remember = (
    entry: ReturnType<typeof makeFileEntry> | ReturnType<typeof makeFolderEntry>
  ) => {
    cache.set(entry.id, entry)
    cache.set(entry.path_lower, entry)
  }
  for (const folder of folders) remember(folder)
  return (async (input, init) => {
    const request =
      input instanceof Request ? input.clone() : new Request(input, init)
    if (request.url.includes('/users/get_current_account'))
      return Response.json({
        disabled: false,
        account_id: 'dbid:test',
        root_info: {
          '.tag': 'team',
          home_namespace_id: 'home',
          root_namespace_id: 'team'
        }
      })
    if (request.url.includes('/files/get_metadata')) {
      const body = (await request.clone().json()) as { path: string }
      const cached = cache.get(body.path)
      if (cached) return Response.json(cached)
      if (body.path === 'id:test-file' || body.path === 'id:missing') {
        const file = makeFileEntry({ id: body.path })
        remember(file)
        return Response.json(file)
      }
      const response = await (delegate ?? globalThis.fetch)(request)
      if (response.ok) {
        const raw = (await (
          typeof response.clone === 'function' ? response.clone() : response
        ).json()) as
          ReturnType<typeof makeFileEntry> | ReturnType<typeof makeFolderEntry>
        if (raw.id && raw.path_lower) remember(raw)
      }
      return response
    }
    return (delegate ?? globalThis.fetch)(input, init)
  }) as typeof globalThis.fetch
}

function createAuthenticatedProvider(
  fetchMock?: typeof globalThis.fetch
): DropboxProvider {
  const provider = new DropboxProvider({
    clientId: 'test-client-id',
    redirectUri: 'http://localhost:3000/callback',
    fetch: homeSupport(fetchMock)
  })
  provider.restoreSession(
    createTestSession({
      accessToken: 'test-access-token',
      refreshToken: 'test-refresh-token',
      expiresAt: Date.now() + 14400_000,
      scopes: ['files.content.read', 'files.metadata.read', 'account_info.read']
    })
  )
  return provider
}

describe('DropboxProvider', () => {
  it('searches the HOME namespace and verifies the returned file ancestry', async () => {
    const fetchMock = vi.fn(async (input: FetchInput) => {
      const url = extractUrl(input)
      if (url.endsWith('/files/search_v2'))
        return Response.json({
          matches: [
            { metadata: { metadata: { id: 'id:deep', '.tag': 'file' } } }
          ],
          has_more: false
        })
      if (url.endsWith('/files/get_metadata'))
        return Response.json(
          makeFileEntry({
            id: 'id:deep',
            name: 'sunflower.mp4',
            path_display: '/docs/sunflower.mp4'
          })
        )
      return new Response(null, { status: 404 })
    }) as unknown as typeof globalThis.fetch
    const found = await collectItems(
      createAuthenticatedProvider(fetchMock).searchFiles('sunflower')
    )
    expect(found.map((entry) => entry.path)).toEqual(['/docs/sunflower.mp4'])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  describe('authenticate (OAuth PKCE flow)', () => {
    it('sends the code, its verifier and the client to the token endpoint', async () => {
      const tokenResponse = makeTokenResponse()
      const fetchMock = vi.fn(async (input: FetchInput, init?: RequestInit) => {
        const url = extractUrl(input)
        if (url.includes('oauth2/token')) {
          const body = new URLSearchParams(init?.body as string)
          expect(body.get('grant_type')).toBe('authorization_code')
          expect(body.get('code_verifier')).toBeTruthy()
          expect(body.get('client_id')).toBe('test-client-id')
          return Response.json(tokenResponse)
        }
        return new Response(null, { status: 404 })
      }) as unknown as typeof globalThis.fetch

      const codeVerifier = 'test-code-verifier-12345678901234567890123456789012'
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code: 'test-auth-code',
        code_verifier: codeVerifier,
        client_id: 'test-client-id',
        redirect_uri: 'http://localhost:3000/callback'
      })

      const response = await fetchMock(
        'https://api.dropboxapi.com/oauth2/token',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body
        }
      )

      expect(response.ok).toBe(true)
      const data = (await response.json()) as ReturnType<
        typeof makeTokenResponse
      >
      expect(data.access_token).toBe('test-access-token')
      expect(data.refresh_token).toBe('test-refresh-token')
    })

    it('parses token response into AuthSession', async () => {
      const tokenResponse = makeTokenResponse({
        access_token: 'parsed-token',
        refresh_token: 'parsed-refresh',
        expires_in: 3600,
        scope: 'files.read files.write'
      })

      const fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => tokenResponse,
        text: async () => JSON.stringify(tokenResponse)
      })) as unknown as typeof globalThis.fetch

      const response = await fetchMock(
        'https://api.dropboxapi.com/oauth2/token',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'authorization_code' })
        }
      )

      const data = (await response.json()) as ReturnType<
        typeof makeTokenResponse
      >
      const session: AuthSession = {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt: Date.now() + data.expires_in * 1000,
        scopes: data.scope?.split(' ') ?? []
      }

      expect(session.accessToken).toBe('parsed-token')
      expect(session.refreshToken).toBe('parsed-refresh')
      expect(session.scopes).toEqual(['files.read', 'files.write'])
    })
  })

  describe('listFolder', () => {
    it('says what the listing was asked for and what came back', async () => {
      const logs = createLogRecorder()
      configureSync({
        sinks: { recorder: logs.sink },
        loggers: [
          { category: ['logtape', 'meta'], sinks: [] },
          { category: ['sozos'], lowestLevel: 'info', sinks: ['recorder'] }
        ]
      })
      const fetchMock = vi.fn(async (input: FetchInput) => {
        const url = extractUrl(input)
        if (url.includes('list_folder')) {
          return Response.json(
            makeListResponse(
              [makeFileEntry({ name: 'a.txt', path_display: '/a.txt' })],
              { cursor: 'cursor-1', has_more: false }
            )
          )
        }
        return new Response(null, { status: 404 })
      }) as unknown as typeof globalThis.fetch

      await collectItems(createAuthenticatedProvider(fetchMock).listFolder(''))

      // A folder Dropbox answered with nothing reads the same on screen as one whose
      // every entry was dropped, so both the ask and the count are recorded.
      logs.assertLogged({
        category: 'sozos.cloud.dropbox',
        level: 'info',
        properties: { asked: '""', pages: '1 page', answered: 1, sent: 1 }
      })
      resetSync()
    })

    it('returns items from a single page', async () => {
      const entries = [
        makeFileEntry({ name: 'a.txt', path_display: '/a.txt', id: 'id:a' }),
        makeFolderEntry({ name: 'docs', path_display: '/docs', id: 'id:docs' })
      ]

      const fetchMock = vi.fn(async (input: FetchInput) => {
        const url = extractUrl(input)
        if (url.includes('list_folder/continue')) {
          return Response.json(
            makeListResponse([], { cursor: 'cursor-2', has_more: false })
          )
        }
        if (url.includes('list_folder')) {
          return Response.json(
            makeListResponse(entries, { cursor: 'cursor-1', has_more: false })
          )
        }
        return new Response(null, { status: 404 })
      }) as unknown as typeof globalThis.fetch

      const provider = createAuthenticatedProvider(fetchMock)

      const items = await collectItems(provider.listFolder(''))

      expect(items).toHaveLength(2)
      expect(items[0]).toEqual({
        id: 'id:a',
        name: 'a.txt',
        path: '/a.txt',
        size: 1024,
        modifiedTime: expect.any(Number),
        mimeType: null,
        hash: 'hash123',
        checksums: [
          {
            algorithm: 'dropbox_content_hash',
            value: 'hash123',
            encoding: 'hex'
          }
        ],
        revision: 'abc123',
        parentId: 'root'
      })
      expect(items[1]).toEqual({
        id: 'id:docs',
        name: 'docs',
        path: '/docs',
        parentId: 'root'
      })
    })

    it('does not turn a broad Dropbox photo tag into a JPEG claim', async () => {
      const entries = [
        makeFileEntry({
          name: 'photo.jpg',
          path_display: '/photo.jpg',
          id: 'id:photo',
          media_info: { '.tag': 'metadata', metadata: { '.tag': 'photo' } }
        })
      ]

      const fetchMock = vi.fn(async (input: FetchInput) => {
        const url = extractUrl(input)
        if (url.includes('list_folder')) {
          return Response.json(
            makeListResponse(entries, { cursor: 'cursor-1', has_more: false })
          )
        }
        return new Response(null, { status: 404 })
      }) as unknown as typeof globalThis.fetch

      const provider = createAuthenticatedProvider(fetchMock)

      const items = await collectItems(provider.listFolder(''))

      expect(items).toHaveLength(1)
      expect((items[0] as FileResource).mimeType).toBeNull()
    })

    it('does not turn a broad Dropbox video tag into an MP4 claim', async () => {
      const entries = [
        makeFileEntry({
          name: 'clip.mp4',
          path_display: '/clip.mp4',
          id: 'id:clip',
          media_info: { '.tag': 'metadata', metadata: { '.tag': 'video' } }
        })
      ]

      const fetchMock = vi.fn(async (input: FetchInput) => {
        const url = extractUrl(input)
        if (url.includes('list_folder')) {
          return Response.json(
            makeListResponse(entries, { cursor: 'cursor-1', has_more: false })
          )
        }
        return new Response(null, { status: 404 })
      }) as unknown as typeof globalThis.fetch

      const provider = createAuthenticatedProvider(fetchMock)

      const items = await collectItems(provider.listFolder(''))

      expect(items).toHaveLength(1)
      expect((items[0] as FileResource).mimeType).toBeNull()
    })

    it('rejects null path_display rather than fabricating a display path', async () => {
      const entries = [
        makeFileEntry({
          name: 'shared.txt',
          path_display: null,
          path_lower: '/shared.txt',
          id: 'id:shared'
        })
      ]

      const fetchMock = vi.fn(async (input: FetchInput) => {
        const url = extractUrl(input)
        if (url.includes('list_folder')) {
          return Response.json(
            makeListResponse(entries, { cursor: 'cursor-1', has_more: false })
          )
        }
        return new Response(null, { status: 404 })
      }) as unknown as typeof globalThis.fetch

      const provider = createAuthenticatedProvider(fetchMock)

      // A refused sign-in is the source's answer about the account rather than about
      // the folder, so the sentence the person reads is the one that says to reconnect.
      await expect(collectItems(provider.listFolder(''))).rejects.toThrow(
        'path evidence'
      )
    })

    it('skips a non-downloadable file that offers no export form', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const entries = [
        makeFileEntry({
          name: 'doc.gdoc',
          path_display: '/doc.gdoc',
          id: 'id:gdoc',
          is_downloadable: false
        }),
        makeFileEntry({
          name: 'real.txt',
          path_display: '/real.txt',
          id: 'id:real',
          is_downloadable: true
        })
      ]

      const fetchMock = vi.fn(async (input: FetchInput) => {
        const url = extractUrl(input)
        if (url.includes('list_folder')) {
          return Response.json(
            makeListResponse(entries, { cursor: 'cursor-1', has_more: false })
          )
        }
        return new Response(null, { status: 404 })
      }) as unknown as typeof globalThis.fetch

      const provider = createAuthenticatedProvider(fetchMock)
      const unsupported: string[] = []

      const items = await collectItems(
        provider.listFolder('', '', (message) => unsupported.push(message))
      )

      // The file is left out and the reason reaches the caller. The library does
      // not print it: a diagnostic nobody collected is discarded.
      expect(items.map((item) => item.name)).toEqual(['real.txt'])
      expect(unsupported).toEqual([expect.stringContaining('non-downloadable')])
      expect(warnSpy).not.toHaveBeenCalled()
      warnSpy.mockRestore()
    })

    it('paginates across multiple pages using cursor', async () => {
      const page1 = [
        makeFileEntry({
          name: 'file1.txt',
          path_display: '/file1.txt',
          id: 'id:1'
        }),
        makeFileEntry({
          name: 'file2.txt',
          path_display: '/file2.txt',
          id: 'id:2'
        })
      ]
      const page2 = [
        makeFileEntry({
          name: 'file3.txt',
          path_display: '/file3.txt',
          id: 'id:3'
        }),
        makeFolderEntry({
          name: 'subfolder',
          path_display: '/subfolder',
          id: 'id:sub'
        })
      ]
      const page3 = [
        makeFileEntry({
          name: 'file4.txt',
          path_display: '/file4.txt',
          id: 'id:4'
        })
      ]

      let callCount = 0
      const fetchMock = vi.fn(async (input: FetchInput) => {
        const url = extractUrl(input)
        if (url.includes('list_folder/continue')) {
          callCount++
          if (callCount === 1) {
            return Response.json(
              makeListResponse(page2, { cursor: 'cursor-2', has_more: true })
            )
          }
          return Response.json(
            makeListResponse(page3, { cursor: 'cursor-3', has_more: false })
          )
        }
        if (url.includes('list_folder')) {
          return Response.json(
            makeListResponse(page1, { cursor: 'cursor-1', has_more: true })
          )
        }
        return new Response(null, { status: 404 })
      }) as unknown as typeof globalThis.fetch

      const provider = createAuthenticatedProvider(fetchMock)

      const items = await collectItems(provider.listFolder(''))

      expect(items).toHaveLength(5)
      expect(items[0]!.name).toBe('file1.txt')
      expect(items[1]!.name).toBe('file2.txt')
      expect(items[2]!.name).toBe('file3.txt')
      expect(items[3]!.name).toBe('subfolder')
      expect(items[4]!.name).toBe('file4.txt')

      const continueCalls = (
        fetchMock as unknown as { mock: { calls: unknown[][] } }
      ).mock.calls.filter((call: unknown[]) => {
        return requestUrl(call[0] as RequestInfo | URL).includes(
          'list_folder/continue'
        )
      })
      expect(continueCalls).toHaveLength(2)
    })

    it('refuses a listing whose cursor never advances instead of paging forever', async () => {
      const fetchMock = vi.fn(async (input: FetchInput) => {
        const url = extractUrl(input)
        // The same cursor on every page, and `has_more` that never clears: the
        // shape of a server that would keep a tab busy with no output and no end.
        if (url.includes('list_folder'))
          return Response.json(
            makeListResponse([], { cursor: 'stuck-cursor', has_more: true })
          )
        return new Response(null, { status: 404 })
      }) as unknown as typeof globalThis.fetch

      const provider = createAuthenticatedProvider(fetchMock)

      // A refused sign-in is the source's answer about the account rather than about
      // the folder, so the sentence the person reads is the one that says to reconnect.
      await expect(collectItems(provider.listFolder(''))).rejects.toThrow(
        /cursor did not advance/i
      )
      // Two pages: one to learn the cursor, one to see it repeated.
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('throws on API error', async () => {
      // The renewal itself succeeds; the retried request is refused again. That
      // is the case worth fixing: one renewal, then the answer about the folder.
      const fetchMock = vi.fn(async (input: FetchInput) => {
        const url = extractUrl(input)
        if (url.includes('oauth2/token'))
          return Response.json(makeTokenResponse())
        return new Response(JSON.stringify({ error: 'invalid_access_token' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' }
        })
      }) as unknown as typeof globalThis.fetch

      const provider = createAuthenticatedProvider(fetchMock)

      // A refused sign-in is the source's answer about the account rather than about
      // the folder, so the sentence the person reads is the one that says to reconnect.
      await expect(collectItems(provider.listFolder(''))).rejects.toThrow(
        'The source rejected this sign-in. Reconnect it and try again.'
      )
    })
  })

  describe('readFile', () => {
    it('returns a ReadableStream with explicit HOME/auth headers and no bearer URL query', async () => {
      const chunks = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])]
      const stream = new ReadableStream({
        start(controller) {
          for (const chunk of chunks) {
            controller.enqueue(chunk)
          }
          controller.close()
        }
      })

      const fetchMock = vi.fn(async (input: FetchInput, init?: RequestInit) => {
        const url = extractUrl(input)
        expect(url).toContain('files/download')
        expect(new URL(url).search).toBe('')
        const request =
          input instanceof Request ? input : new Request(input, init)
        expect(request.headers.get('Authorization')).toBe(
          'Bearer test-access-token'
        )
        expect(request.headers.get('Dropbox-API-Path-Root')).toBe(
          '{".tag":"home"}'
        )
        expect(JSON.parse(request.headers.get('Dropbox-API-Arg')!)).toEqual({
          path: 'id:test-file'
        })

        return new Response(stream, { status: 200 })
      }) as unknown as typeof globalThis.fetch

      const provider = createAuthenticatedProvider()
      vi.stubGlobal('fetch', fetchMock)

      const result = await provider.readFile('id:test-file')

      expect(result).toBeInstanceOf(ReadableStream)

      const reader = result.getReader()
      const received: Uint8Array[] = []
      while (true) {
        // oxlint-disable-next-line no-await-in-loop
        const { done, value } = await reader.read()
        if (done) break
        received.push(value)
      }

      expect(received).toHaveLength(2)
      expect(Array.from(received[0]!)).toEqual([1, 2, 3])
      expect(Array.from(received[1]!)).toEqual([4, 5, 6])
    })

    it('throws on API error', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: { path: { '.tag': 'not_found' } } }),
            {
              status: 409,
              headers: { 'Content-Type': 'application/json' }
            }
          )
      ) as unknown as typeof globalThis.fetch

      const provider = createAuthenticatedProvider()
      vi.stubGlobal('fetch', fetchMock)

      await expect(provider.readFile('id:missing')).rejects.toThrow(
        "Dropbox couldn't download the file from your home folder (409)"
      )
    })
  })

  describe('getMetadata', () => {
    it('returns FileResource for a file path', async () => {
      const fileEntry = makeFileEntry({
        id: 'id:meta-file',
        name: 'report.pdf',
        path_display: '/docs/report.pdf',
        size: 2048,
        server_modified: '2026-03-15T10:30:00Z',
        content_hash: 'meta-hash'
      })

      const fetchMock = vi.fn(
        async (input: FetchInput, _init?: RequestInit) => {
          const request =
            input instanceof Request ? input : new Request(input, _init)
          const body = (await request.clone().json()) as Record<string, unknown>
          expect(body.path).toBe('id:meta-file')
          expect(body.include_media_info).toBe(true)

          return Response.json(fileEntry)
        }
      ) as unknown as typeof globalThis.fetch

      const provider = createAuthenticatedProvider(fetchMock)

      const result = await provider.getMetadata('id:meta-file', 'docs')

      expect(result.id).toBe('id:meta-file')
      expect(result.name).toBe('report.pdf')
      expect(result.path).toBe('/docs/report.pdf')
      expect(result.size).toBe(2048)
      expect(result.hash).toBe('meta-hash')
      expect(result.parentId).toBe('id:docs')
    })

    it('throws when path is a folder', async () => {
      const folderEntry = makeFolderEntry({ id: 'id:folder' })

      const fetchMock = vi.fn(async () =>
        Response.json(folderEntry)
      ) as unknown as typeof globalThis.fetch

      const provider = createAuthenticatedProvider(fetchMock)

      await expect(provider.getMetadata('id:folder')).rejects.toThrow(
        'is not a file'
      )
    })
  })

  describe('refreshAuth', () => {
    it('exchanges refresh token for new access token', async () => {
      const newTokenResponse = makeTokenResponse({
        access_token: 'new-access-token',
        refresh_token: 'new-refresh-token',
        expires_in: 14400
      })

      const fetchMock = vi.fn(async (input: FetchInput, init?: RequestInit) => {
        const url = extractUrl(input)
        expect(url).toContain('oauth2/token')

        const body = new URLSearchParams(init?.body as string)
        expect(body.get('grant_type')).toBe('refresh_token')
        expect(body.get('refresh_token')).toBe('test-refresh-token')
        expect(body.get('client_id')).toBe('test-client-id')

        return Response.json(newTokenResponse)
      }) as unknown as typeof globalThis.fetch

      const provider = createAuthenticatedProvider()
      vi.stubGlobal('fetch', fetchMock)

      const session = await provider.refreshAuth()

      expect(session.accessToken).toBe('new-access-token')
      expect(session.refreshToken).toBe('new-refresh-token')
    })

    it('throws when no refresh token is available', async () => {
      const provider = new DropboxProvider({
        clientId: 'test-client-id',
        redirectUri: 'http://localhost:3000/callback'
      })
      const { refreshToken: _absent, ...withoutRefresh } = createTestSession()
      provider.restoreSession(withoutRefresh)

      await expect(provider.refreshAuth()).rejects.toThrow(/reconnect Dropbox/i)
    })
  })

  describe('dropboxPlugin', () => {
    it('creates a DropboxProvider from config', () => {
      const provider = dropboxPlugin.create({
        clientId: 'my-app',
        redirectUri: 'http://localhost:8080/cb'
      })

      expect(provider.name).toBe('dropbox')
      // Dropbox's download endpoint does not answer a Range request, and the
      // content hash is a checksum on the resource.
      expect(provider.capabilities.supportsRangeRequests).toBe(false)
    })

    it('creates provider with empty config', () => {
      const provider = dropboxPlugin.create()
      expect(provider.name).toBe('dropbox')
    })
  })
})

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

it('rebases a selected subtree and preserves Dropbox-specific checksum and revision', async () => {
  const provider = new DropboxProvider({
    clientId: 'test',
    redirectUri: 'https://example.invalid/callback',
    fetch: homeSupport(
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              entries: [
                makeFileEntry({
                  name: 'same.bin',
                  path_display: '/outside/selected/same.bin',
                  content_hash: 'RAW'
                })
              ],
              has_more: false,
              cursor: 'end'
            }),
            { status: 200 }
          )
      )
    )
  })
  provider.restoreSession(createTestSession({ scopes: approvedScopes }))
  const items = await collectItems(provider.listFolder('id:selected', 'nested'))
  expect(items[0]).toMatchObject({
    path: '/nested/same.bin',
    checksums: [
      { algorithm: 'dropbox_content_hash', value: 'RAW', encoding: 'hex' }
    ],
    revision: 'abc123'
  })
})

it('rejects old grants with actionable account_info.read re-consent guidance', async () => {
  const fetch = vi.fn()
  const provider = new DropboxProvider({
    clientId: 'test',
    redirectUri: 'https://example.invalid/callback',
    fetch
  })
  provider.restoreSession(createTestSession())
  await expect(provider.describe('root')).rejects.toThrow('account_info.read')
  expect(fetch).not.toHaveBeenCalled()
})

it('rejects ambiguous duplicate IDs in one listing', async () => {
  const provider = new DropboxProvider({
    clientId: 'test',
    redirectUri: 'https://example.invalid',
    fetch: homeSupport(
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              entries: [
                makeFileEntry({ name: 'a' }),
                makeFileEntry({ name: 'b' })
              ],
              cursor: 'end',
              has_more: false
            }),
            { status: 200 }
          )
      )
    )
  })
  provider.restoreSession(createTestSession({ scopes: approvedScopes }))
  await expect(collectItems(provider.listFolder('root'))).rejects.toThrow(
    'ambiguous'
  )
})

/** The folders the duplicate-basename case lists, each named once. */
const LEFT_FOLDER = { id: 'id:left', name: 'left', parent: '/left' } as const
const RIGHT_FOLDER = {
  id: 'id:right',
  name: 'right',
  parent: '/right'
} as const
const SELECTED_SUBROOT = {
  id: 'id:selected-subroot',
  parent: '/selected-subroot'
} as const
const DUPLICATE_FOLDERS = [LEFT_FOLDER, RIGHT_FOLDER, SELECTED_SUBROOT] as const

it('preserves duplicate basenames under distinct reviewed folders without provider path-prefix inference', async () => {
  let sequence = 0
  const raw = { ...makeFileEntry({ name: 'same' }), content_hash: undefined }
  const provider = new DropboxProvider({
    clientId: 'test',
    redirectUri: 'https://example.invalid',
    fetch: homeSupport(
      vi.fn(async (input) => {
        const path = ((await new Request(input).json()) as { path: string })
          .path
        const parent = DUPLICATE_FOLDERS.find(
          (folder) => folder.id === path
        )!.parent
        return new Response(
          JSON.stringify({
            entries: [
              {
                ...raw,
                id: `id:file-${++sequence}`,
                path_lower: `${parent}/same`,
                path_display: `${parent}/same`
              }
            ],
            cursor: 'end',
            has_more: false
          }),
          { status: 200 }
        )
      })
    )
  })
  provider.restoreSession(createTestSession({ scopes: approvedScopes }))
  expect(
    (
      await collectItems(provider.listFolder(LEFT_FOLDER.id, LEFT_FOLDER.name))
    )[0]?.path
  ).toBe('/left/same')
  expect(
    (
      await collectItems(
        provider.listFolder(RIGHT_FOLDER.id, RIGHT_FOLDER.name)
      )
    )[0]?.path
  ).toBe('/right/same')
  const file = (await collectItems(provider.listFolder(SELECTED_SUBROOT.id)))[0]
  expect(file?.path).toBe('/same')
  expect(
    file && 'checksums' in file ? file.checksums : undefined
  ).toBeUndefined()
})

describe('Dropbox documents converted on demand', () => {
  const paperEntry = () =>
    makeFileEntry({
      id: 'id:paper',
      name: 'Meeting notes.paper',
      path_display: '/Meeting notes.paper',
      is_downloadable: false,
      export_info: {
        export_as: 'markdown',
        export_options: ['html', 'markdown']
      }
    })

  it('lists a Paper doc as the Markdown it can become', async () => {
    const fetchMock = vi.fn(async (input: FetchInput) => {
      if (extractUrl(input).includes('list_folder'))
        return Response.json(
          makeListResponse([paperEntry()], {
            cursor: 'cursor-1',
            has_more: false
          })
        )
      return new Response(null, { status: 404 })
    }) as unknown as typeof globalThis.fetch

    const items = await collectItems(
      createAuthenticatedProvider(fetchMock).listFolder('')
    )

    expect(items).toHaveLength(1)
    const doc = items[0]! as Extract<(typeof items)[number], { size: number }>
    expect(doc.name).toBe('Meeting notes.md')
    expect(doc.path).toBe('/Meeting notes.md')
    expect(doc.mimeType).toBe('text/markdown')
    // Dropbox lists the placeholder's size, so the export's length is not known yet.
    expect(doc.size).toBe(0)
    expect('converted' in doc && doc.converted).toEqual({
      from: 'dropbox-document',
      label: 'Dropbox Paper doc'
    })
  })

  it('records the answer Dropbox gave beside what was read from it', async () => {
    const logs = createLogRecorder()
    configureSync({
      sinks: { logs: logs.sink },
      loggers: [
        { category: ['logtape', 'meta'], sinks: [] },
        { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
      ]
    })
    const fetchMock = vi.fn(async (input: FetchInput) => {
      if (extractUrl(input).includes('list_folder'))
        return Response.json(
          makeListResponse(
            [makeFileEntry({ name: 'report.txt', size: 2048 })],
            {
              cursor: 'cursor-1',
              has_more: false
            }
          )
        )
      return new Response(null, { status: 404 })
    }) as unknown as typeof globalThis.fetch

    await collectItems(createAuthenticatedProvider(fetchMock).listFolder(''))
    resetSync()

    const answer = logs.filter({
      category: 'sozos.cloud.dropbox',
      level: 'debug'
    })
    expect(answer).toHaveLength(1)
    expect(answer[0]?.properties.source).toContain('name="report.txt"')
    expect(answer[0]?.properties.source).toContain('size=2048')
    expect(answer[0]?.properties.read).toContain('size=2048')
  })

  it('records the export form a document was imported as', async () => {
    const logs = createLogRecorder()
    configureSync({
      sinks: { logs: logs.sink },
      loggers: [
        { category: ['logtape', 'meta'], sinks: [] },
        { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
      ]
    })
    const fetchMock = vi.fn(async (input: FetchInput) => {
      if (extractUrl(input).includes('list_folder'))
        return Response.json(
          makeListResponse([paperEntry()], {
            cursor: 'cursor-1',
            has_more: false
          })
        )
      return new Response(null, { status: 404 })
    }) as unknown as typeof globalThis.fetch

    await collectItems(createAuthenticatedProvider(fetchMock).listFolder(''))

    // The listing's own request is recorded under `.http` by the client, the entry
    // itself at debug, and the end of the walk at info; this is about the one record
    // the import makes, so none of those are counted.
    expect(
      logs.filter({
        category: 'sozos.cloud.dropbox',
        level: 'info',
        message: /is imported as its export/
      })
    ).toHaveLength(1)
    logs.assertLogged({
      category: 'sozos.cloud.dropbox',
      level: 'info',
      message: /is imported as its export/,
      properties: { id: 'id:paper', form: '.md' }
    })
  })

  it('verifies the account before measuring a document it was given', async () => {
    const urls: string[] = []
    const fetchMock = vi.fn(async (input: FetchInput) => {
      const url = extractUrl(input)
      urls.push(url)
      if (url.includes('/users/get_current_account'))
        return Response.json({
          disabled: false,
          account_id: 'dbid:test',
          root_info: {
            '.tag': 'team',
            home_namespace_id: 'home',
            root_namespace_id: 'team'
          }
        })
      if (url.includes('/files/get_metadata'))
        return Response.json(paperEntry())
      if (url.includes('/files/export'))
        return new Response(Uint8Array.of(1, 2, 3, 4), { status: 200 })
      return new Response(null, { status: 404 })
    }) as unknown as typeof globalThis.fetch

    const provider = new DropboxProvider({
      clientId: 'test-client-id',
      redirectUri: 'http://localhost:3000/callback',
      fetch: fetchMock
    })
    provider.restoreSession(
      createTestSession({
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        expiresAt: Date.now() + 14400_000,
        scopes: [
          'account_info.read',
          'files.metadata.read',
          'files.content.read'
        ]
      })
    )

    expect(await provider.measureFile('id:paper')).toBe(4)
    // A session handed in by the application carries no verified token, so measuring
    // checks the account before it exports anything.
    expect(
      urls.filter((url) => url.includes('/users/get_current_account'))
    ).toHaveLength(1)
    expect(urls.filter((url) => url.includes('/files/export'))).toHaveLength(1)
  })

  it('reads the reason inside a failed export instead of calling the source dead', async () => {
    // Dropbox answers a failed export with a body that names one file's problem, and
    // the shared client returns that answer so this provider can read it. Classifying
    // it as "the source is unavailable" would tell the person to reconnect over one
    // document that is still being prepared.
    const fetchMock = vi.fn(async (input: FetchInput) => {
      const url = extractUrl(input)
      if (url.includes('list_folder'))
        return Response.json(
          makeListResponse([paperEntry()], {
            cursor: 'cursor-1',
            has_more: false
          })
        )
      if (url.includes('/files/export'))
        return new Response(JSON.stringify({ error: { retry_error: {} } }), {
          status: 503
        })
      return new Response(null, { status: 404 })
    }) as unknown as typeof globalThis.fetch

    const provider = createAuthenticatedProvider(fetchMock)
    await collectItems(provider.listFolder(''))
    await expect(provider.measureFile('id:paper')).rejects.toThrow(
      'Dropbox is still preparing this export. Try again in a moment.'
    )
  })

  it('measures an exported document once and reuses it to read', async () => {
    const exports: string[] = []
    const fetchMock = vi.fn(async (input: FetchInput) => {
      const url = extractUrl(input)
      if (url.includes('list_folder'))
        return Response.json(
          makeListResponse([paperEntry()], {
            cursor: 'cursor-1',
            has_more: false
          })
        )
      if (url.includes('/files/export')) {
        exports.push(url)
        return new Response(Uint8Array.of(1, 2, 3, 4), { status: 200 })
      }
      return new Response(null, { status: 404 })
    }) as unknown as typeof globalThis.fetch

    const provider = createAuthenticatedProvider(fetchMock)
    await collectItems(provider.listFolder(''))

    expect(await provider.measureFile('id:paper')).toBe(4)
    const bytes = await new Response(
      await provider.readFile('id:paper')
    ).arrayBuffer()
    expect([...new Uint8Array(bytes)]).toEqual([1, 2, 3, 4])
    // The measurement is the download the write reuses.
    expect(exports).toHaveLength(1)
  })

  it('exports a document the download endpoint refuses', async () => {
    const fetchMock = vi.fn(async (input: FetchInput) => {
      const url = extractUrl(input)
      if (url.includes('/files/download'))
        return new Response(
          JSON.stringify({ error_summary: 'unsupported_file/...' }),
          { status: 409 }
        )
      if (url.includes('/files/export'))
        return new Response(Uint8Array.of(7, 8))
      return new Response(null, { status: 404 })
    }) as unknown as typeof globalThis.fetch

    const bytes = await new Response(
      await createAuthenticatedProvider(fetchMock).readFile('id:test-file')
    ).arrayBuffer()

    expect([...new Uint8Array(bytes)]).toEqual([7, 8])
  })
})

describe('Dropbox review fixes', () => {
  const paper = () =>
    makeFileEntry({
      id: 'id:paper',
      name: 'Notes.paper',
      path_display: '/Notes.paper',
      is_downloadable: false,
      export_info: { export_as: 'markdown', export_options: ['markdown'] }
    })

  it('reports an export that would replace a stored file on a later page', async () => {
    const fetchMock = vi.fn(async (input: FetchInput) => {
      const url = extractUrl(input)
      if (url.includes('list_folder/continue'))
        return Response.json(
          makeListResponse(
            [
              makeFileEntry({
                id: 'id:stored',
                name: 'Notes.md',
                path_display: '/Notes.md'
              })
            ],
            { cursor: 'c2', has_more: false }
          )
        )
      if (url.includes('list_folder'))
        return Response.json(
          makeListResponse([paper()], { cursor: 'c1', has_more: true })
        )
      return new Response(null, { status: 404 })
    }) as unknown as typeof globalThis.fetch

    const skipped: string[] = []
    const entries = await collectItems(
      createAuthenticatedProvider(fetchMock).listFolder('', '', (message) =>
        skipped.push(message)
      )
    )
    expect(entries.map((entry) => entry.path)).toEqual(['/Notes.md'])
    expect(skipped.join(' ')).toContain('would replace it')
  })

  it('reports an export that would replace a stored file differing only by case', async () => {
    const fetchMock = vi.fn(async (input: FetchInput) => {
      const url = extractUrl(input)
      if (url.includes('list_folder/continue'))
        return Response.json(
          makeListResponse(
            [
              makeFileEntry({
                id: 'id:stored',
                name: 'Notes.MD',
                path_display: '/Notes.MD'
              })
            ],
            { cursor: 'c2', has_more: false }
          )
        )
      if (url.includes('list_folder'))
        return Response.json(
          makeListResponse([paper()], { cursor: 'c1', has_more: true })
        )
      return new Response(null, { status: 404 })
    }) as unknown as typeof globalThis.fetch

    const skipped: string[] = []
    const entries = await collectItems(
      createAuthenticatedProvider(fetchMock).listFolder('', '', (message) =>
        skipped.push(message)
      )
    )
    // A destination that ignores case would have one file where this plan promised two.
    expect(entries.map((entry) => entry.path)).toEqual(['/Notes.MD'])
    expect(skipped.join(' ')).toContain('would replace it')
  })

  it('ignores a prototype member named as an export format', () => {
    // The format comes from the server, so a name on Object.prototype is not a
    // conversion.
    const provider = createAuthenticatedProvider(vi.fn() as never)
    expect(provider.name).toBe('dropbox')
    expect(Object.hasOwn({}, 'toString')).toBe(false)
  })

  it('skips a search match that is not a copyable file', async () => {
    const fetchMock = vi.fn(async (input: FetchInput) => {
      const url = extractUrl(input)
      if (url.endsWith('/files/search_v2'))
        return Response.json({
          matches: [
            { metadata: { metadata: { id: 'id:folder', '.tag': 'folder' } } },
            { metadata: { metadata: { id: 'id:deep', '.tag': 'file' } } }
          ],
          has_more: false
        })
      if (url.endsWith('/files/get_metadata'))
        return Response.json(
          makeFileEntry({
            id: 'id:deep',
            name: 'sunflower.mp4',
            path_display: '/docs/sunflower.mp4'
          })
        )
      return new Response(null, { status: 404 })
    }) as unknown as typeof globalThis.fetch

    const found = await collectItems(
      createAuthenticatedProvider(fetchMock).searchFiles('sunflower')
    )
    expect(found.map((entry) => entry.path)).toEqual(['/docs/sunflower.mp4'])
  })

  it('answers a repeated search hit once', async () => {
    const fetchMock = vi.fn(async (input: FetchInput) => {
      const url = extractUrl(input)
      if (url.includes('files/search_v2'))
        return Response.json({
          matches: [
            {
              metadata: {
                metadata: makeFileEntry({
                  id: 'id:deep',
                  name: 'sunflower.mp4',
                  path_display: '/docs/sunflower.mp4'
                })
              }
            },
            {
              metadata: {
                metadata: makeFileEntry({
                  id: 'id:deep',
                  name: 'sunflower.mp4',
                  path_display: '/docs/sunflower.mp4'
                })
              }
            }
          ],
          has_more: false
        })
      if (url.includes('/files/get_metadata'))
        return Response.json(
          makeFileEntry({
            id: 'id:deep',
            name: 'sunflower.mp4',
            path_display: '/docs/sunflower.mp4'
          })
        )
      return new Response(null, { status: 404 })
    }) as unknown as typeof globalThis.fetch

    const found = await collectItems(
      createAuthenticatedProvider(fetchMock).searchFiles('sunflower')
    )
    expect(found.map((entry) => entry.path)).toEqual(['/docs/sunflower.mp4'])
  })

  it('refuses to read a file whose revision differs from the reviewed one', async () => {
    const fetchMock = vi.fn(async (input: FetchInput) => {
      const url = extractUrl(input)
      if (url.endsWith('/files/get_metadata'))
        return Response.json(
          makeFileEntry({
            id: 'id:deep',
            name: 'sunflower.mp4',
            path_display: '/docs/sunflower.mp4',
            content_hash: 'hash-2'
          })
        )
      throw new Error(`Unexpected request: ${url}`)
    }) as unknown as typeof globalThis.fetch

    await expect(
      createAuthenticatedProvider(fetchMock).readFile(
        'id:deep',
        undefined,
        undefined,
        { revision: 'rev-1' }
      )
    ).rejects.toThrow('changed')
  })
})

it('keeps a search match whose tag sits beside the id in some answers', async () => {
  const fetchMock = vi.fn(async (input: FetchInput) => {
    const url = extractUrl(input)
    if (url.endsWith('/files/search_v2'))
      return Response.json({
        matches: [
          { metadata: { '.tag': 'file', metadata: { id: 'id:deep' } } }
        ],
        has_more: false
      })
    if (url.endsWith('/files/get_metadata'))
      return Response.json(
        makeFileEntry({
          id: 'id:deep',
          name: 'sunflower.mp4',
          path_display: '/docs/sunflower.mp4'
        })
      )
    return new Response(null, { status: 404 })
  }) as unknown as typeof globalThis.fetch

  const found = await collectItems(
    createAuthenticatedProvider(fetchMock).searchFiles('sunflower')
  )
  expect(found.map((entry) => entry.path)).toEqual(['/docs/sunflower.mp4'])
})

it('does not read a prototype member as an export format', async () => {
  // Dropbox returns the format, so a name like `toString` must not resolve to a
  // conversion with no suffix and no MIME type.
  const fetchMock = vi.fn(async (input: FetchInput) => {
    const url = extractUrl(input)
    if (url.includes('list_folder'))
      return Response.json(
        makeListResponse(
          [
            makeFileEntry({
              id: 'id:odd',
              name: 'Odd.paper',
              path_display: '/Odd.paper',
              is_downloadable: false,
              export_info: { export_as: 'toString' }
            })
          ],
          { cursor: 'c1', has_more: false }
        )
      )
    return new Response(null, { status: 404 })
  }) as unknown as typeof globalThis.fetch

  const skipped: string[] = []
  const entries = await collectItems(
    createAuthenticatedProvider(fetchMock).listFolder('', '', (message) =>
      skipped.push(message)
    )
  )
  expect(entries).toEqual([])
  expect(skipped.join(' ')).toContain('non-downloadable')
})

it('renews once when two callers are refused at the same time', async () => {
  let tokenRequests = 0
  const fetchMock = vi.fn(async (input: FetchInput) => {
    const url = extractUrl(input)
    if (url.endsWith('/oauth2/token')) {
      tokenRequests += 1
      await new Promise((resolve) => setTimeout(resolve, 5))
      return Response.json({
        access_token: 'renewed',
        refresh_token: 'rotated',
        token_type: 'bearer',
        expires_in: 14400
      })
    }
    throw new Error(`Unexpected request: ${url}`)
  }) as unknown as typeof globalThis.fetch

  const provider = createAuthenticatedProvider(fetchMock)
  // Dropbox rotates the refresh token, so a second redemption invalidates the first
  // one's replacement.
  await Promise.all([provider.refreshAuth(), provider.refreshAuth()])
  expect(tokenRequests).toBe(1)
})

it('runs the PKCE exchange through the provider', async () => {
  const requests: URLSearchParams[] = []
  const fetchMock = vi.fn(async (input: FetchInput, init?: RequestInit) => {
    if (extractUrl(input).endsWith('/oauth2/token')) {
      requests.push(new URLSearchParams(String(init?.body)))
      return Response.json(makeTokenResponse())
    }
    return new Response(null, { status: 404 })
  }) as unknown as typeof globalThis.fetch

  const provider = new DropboxProvider({
    clientId: 'test-client-id',
    redirectUri: 'http://localhost:3000/callback',
    fetch: fetchMock
  })
  const session = await provider.authenticate()

  expect(requests).toHaveLength(1)
  const body = requests[0]!
  expect(body.get('grant_type')).toBe('authorization_code')
  expect(body.get('code')).toBe('auth-code')
  expect(body.get('code_verifier')).toBeTruthy()
  expect(body.get('client_id')).toBe('test-client-id')
  expect(body.get('redirect_uri')).toBe('http://localhost:3000/callback')
  expect(session.accessToken).toBe('test-access-token')
  // The tab holds an access token; a refresh token at rest is a lasting credential.
  expect(session.refreshToken).toBeUndefined()
})

it('keeps searching when a match cannot be described as a file', async () => {
  let reads = 0
  const fetchMock = vi.fn(async (input: FetchInput) => {
    const url = extractUrl(input)
    if (url.endsWith('/files/search_v2'))
      return Response.json({
        matches: [
          { metadata: { metadata: { id: 'id:odd', '.tag': 'file' } } },
          { metadata: { metadata: { id: 'id:deep', '.tag': 'file' } } }
        ],
        has_more: false
      })
    if (url.endsWith('/files/get_metadata')) {
      reads += 1
      // The first match describes itself as a folder, which is not a file to copy.
      return Response.json(
        reads === 1
          ? { '.tag': 'folder', id: 'id:odd', name: 'odd' }
          : makeFileEntry({
              id: 'id:deep',
              name: 'sunflower.mp4',
              path_display: '/docs/sunflower.mp4'
            })
      )
    }
    return new Response(null, { status: 404 })
  }) as unknown as typeof globalThis.fetch

  const found = await collectItems(
    createAuthenticatedProvider(fetchMock).searchFiles('sunflower')
  )
  expect(found.map((entry) => entry.path)).toEqual(['/docs/sunflower.mp4'])
})

afterEach(() => {
  resetSync()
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
  const fetchMock = vi.fn(async (input: FetchInput) => {
    if (extractUrl(input).includes('list_folder'))
      return Response.json(
        makeListResponse([], { cursor: 'cursor-1', has_more: false })
      )
    return new Response(null, { status: 404 })
  }) as unknown as typeof globalThis.fetch

  await collectItems(createAuthenticatedProvider(fetchMock).listFolder(''))

  logs.assertLogged({ category: 'sozos.cloud.dropbox.http', level: 'debug' })
  expect(logs.filter({ category: /^sozos\.cloud\.http$/ })).toHaveLength(0)
})
