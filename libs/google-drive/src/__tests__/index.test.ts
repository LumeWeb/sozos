import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GoogleDriveProvider, gdrivePlugin } from '..'
import type { FileResource, FolderResource } from '@sozos/contracts'
import {
  mockFetchQueue,
  collectItems,
  jsonResponse
} from '@sozos/cloud/testing'

function driveFileResponse(
  files: Array<{
    id: string
    name: string
    mimeType: string
    size?: string
    modifiedTime?: string
    md5Checksum?: string
    parents?: string[]
    trashed?: boolean
  }>,
  nextPageToken?: string
): Response {
  return new Response(
    JSON.stringify({
      kind: 'drive#fileList',
      incompleteSearch: false,
      files,
      nextPageToken
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    }
  )
}

async function streamBytes(
  stream: ReadableStream<Uint8Array>
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let length = 0
  const reader = stream.getReader()
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop
    const { value, done } = await reader.read()
    if (done) break
    chunks.push(value)
    length += value.byteLength
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

function makeProvider(
  fetchMock?: typeof globalThis.fetch
): GoogleDriveProvider {
  const provider = new GoogleDriveProvider({
    clientId: 'test-client-id',
    ...(fetchMock ? { fetch: fetchMock } : {})
  })
  provider.restoreSession({
    accessToken: 'test-token',
    expiresAt: Date.now() + 3600_000,
    scopes: ['https://www.googleapis.com/auth/drive.readonly']
  })
  return provider
}

afterEach(() => {
  resetSync()
})

describe('GoogleDriveProvider', () => {
  it('searches beyond unopened folders and reconstructs a root-bound path', async () => {
    const file = {
      id: 'deep',
      name: 'sunflower.mp4',
      mimeType: 'video/mp4',
      size: '100',
      modifiedTime: '2025-01-01T00:00:00Z',
      parents: ['clips']
    }
    const fetchMock = mockFetchQueue([
      driveFileResponse([file]),
      jsonResponse(file),
      jsonResponse({
        id: 'actual-root',
        mimeType: 'application/vnd.google-apps.folder'
      }),
      jsonResponse({
        id: 'clips',
        name: 'Clips',
        mimeType: 'application/vnd.google-apps.folder',
        parents: ['actual-root']
      })
    ])
    const found = await collectItems(
      makeProvider(fetchMock).searchFiles('sunflower')
    )
    expect(found.map((entry) => entry.path)).toEqual(['/Clips/sunflower.mp4'])
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('limits My Drive search to owned files rather than Shared with me results', async () => {
    const fetchMock = mockFetchQueue([driveFileResponse([])])
    expect(
      await collectItems(makeProvider(fetchMock).searchFiles('report'))
    ).toEqual([])
    const [request] = fetchMock.mock.calls[0] as unknown as [Request]
    expect(new URL(request.url).searchParams.get('q')).toContain(
      "'me' in owners"
    )
  })

  it('normalizes the actual My Drive parent ID for top-level selection', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(new Request(input).url)
      if (url.pathname.endsWith('/files/root'))
        return jsonResponse({
          id: 'actual-root-id',
          mimeType: 'application/vnd.google-apps.folder'
        })
      return driveFileResponse([
        {
          id: 'nature',
          name: 'Nature',
          mimeType: 'application/vnd.google-apps.folder',
          parents: ['actual-root-id']
        },
        {
          id: 'readme',
          name: 'README.md',
          mimeType: 'text/markdown',
          size: '4',
          parents: ['actual-root-id']
        }
      ])
    })
    const entries = await collectItems(
      makeProvider(fetchMock).listFolder('root')
    )
    expect(
      entries.map((item) => ({ path: item.path, parentId: item.parentId }))
    ).toEqual([
      { path: '/Nature', parentId: 'root' },
      { path: '/README.md', parentId: 'root' }
    ])
  })

  it('refuses a root listing whose parent disagrees with the verified root ID', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) =>
      new Request(input).url.includes('/files/root?')
        ? jsonResponse({
            id: 'actual-root-id',
            mimeType: 'application/vnd.google-apps.folder'
          })
        : driveFileResponse([
            {
              id: 'wrong',
              name: 'wrong.txt',
              mimeType: 'text/plain',
              size: '4',
              parents: ['other-folder']
            }
          ])
    )
    await expect(
      collectItems(makeProvider(fetchMock).listFolder('root'))
    ).rejects.toThrow('unexpected parent')
  })

  it('rechecks files beneath the actual Drive root without changing reviewed parent IDs', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(new Request(input).url)
      if (url.pathname.endsWith('/files/root'))
        return jsonResponse({
          id: 'actual-root-id',
          mimeType: 'application/vnd.google-apps.folder'
        })
      if (url.pathname.endsWith('/files/readme'))
        return jsonResponse({
          id: 'readme',
          name: 'README.md',
          mimeType: 'text/markdown',
          size: '4',
          parents: ['actual-root-id']
        })
      if (url.pathname.endsWith('/files/photo'))
        return jsonResponse({
          id: 'photo',
          name: 'photo.jpg',
          mimeType: 'image/jpeg',
          size: '5',
          parents: ['nature']
        })
      if (url.pathname.endsWith('/files/nature'))
        return jsonResponse({
          id: 'nature',
          name: 'Nature',
          mimeType: 'application/vnd.google-apps.folder',
          parents: ['actual-root-id']
        })
      throw new Error(`Unexpected Drive request: ${url.pathname}`)
    })
    const provider = makeProvider(fetchMock)
    expect(await provider.getMetadata('readme', '', 'root')).toMatchObject({
      path: '/README.md',
      parentId: 'root'
    })
    expect(await provider.getMetadata('photo', 'Nature', 'root')).toMatchObject(
      { path: '/Nature/photo.jpg', parentId: 'nature' }
    )
  })

  it('rejects incomplete drive-wide search instead of reporting no matches', async () => {
    const provider = makeProvider(
      mockFetchQueue([jsonResponse({ files: [], incompleteSearch: true })])
    )
    await expect(
      collectItems(provider.searchFiles('sunflower'))
    ).rejects.toThrow('incomplete')
  })

  describe('listFolder', () => {
    it('limits My Drive root listing to owned files, not Shared with me', async () => {
      const fetchMock = mockFetchQueue([driveFileResponse([])])
      expect(
        await collectItems(makeProvider(fetchMock).listFolder('root'))
      ).toEqual([])
      const [request] = fetchMock.mock.calls[0] as unknown as [Request]
      expect(new URL(request.url).searchParams.get('q')).toContain(
        "'me' in owners"
      )
    })

    it('keeps direct children of an explicitly opened shared folder visible', async () => {
      const fetchMock = mockFetchQueue([
        driveFileResponse([
          {
            id: 'shared-child',
            name: 'shared.pdf',
            mimeType: 'application/pdf',
            size: '2',
            parents: ['shared-folder']
          }
        ])
      ])
      const items = await collectItems(
        makeProvider(fetchMock).listFolder('shared-folder')
      )
      expect(items.map((item) => item.id)).toEqual(['shared-child'])
      const [request] = fetchMock.mock.calls[0] as unknown as [Request]
      expect(new URL(request.url).searchParams.get('q')).toBe(
        "'shared-folder' in parents and trashed=false"
      )
    })

    it('refuses a listing whose page token never advances instead of paging forever', async () => {
      const fetchMock = mockFetchQueue([
        driveFileResponse([], 'stuck-token'),
        driveFileResponse([], 'stuck-token')
      ])
      await expect(
        collectItems(makeProvider(fetchMock).listFolder('root'))
      ).rejects.toThrow(/cursor did not advance/i)
      // Two pages: one to learn the token, one to see it repeated.
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('refuses a partial page instead of listing fewer files than the folder holds', async () => {
      const provider = makeProvider(
        mockFetchQueue([
          new Response(JSON.stringify({ files: [], incompleteSearch: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          })
        ])
      )
      await expect(collectItems(provider.listFolder('root'))).rejects.toThrow(
        'incomplete'
      )
    })

    it('handles pagination across multiple pages', async () => {
      const page1Files = [
        {
          id: 'f1',
          name: 'file1.txt',
          mimeType: 'text/plain',
          size: '100',
          modifiedTime: '2025-01-01T00:00:00Z',
          md5Checksum: 'abc123',
          parents: ['root']
        }
      ]
      const page2Files = [
        {
          id: 'f2',
          name: 'file2.txt',
          mimeType: 'text/plain',
          size: '200',
          modifiedTime: '2025-01-02T00:00:00Z',
          md5Checksum: 'def456',
          parents: ['root']
        }
      ]

      const fetchMock = mockFetchQueue([
        driveFileResponse(page1Files, 'page2token'),
        driveFileResponse(page2Files)
      ])

      const provider = makeProvider(fetchMock)
      const items = await collectItems<FileResource | FolderResource>(
        provider.listFolder('root')
      )

      expect(items).toHaveLength(2)
      expect(fetchMock).toHaveBeenCalledTimes(2)

      const file1 = items[0] as FileResource
      expect(file1.id).toBe('f1')
      expect(file1.name).toBe('file1.txt')
      expect(file1.mimeType).toBe('text/plain')
      expect(file1.hash).toBe('abc123')

      const file2 = items[1] as FileResource
      expect(file2.id).toBe('f2')
      expect(file2.name).toBe('file2.txt')
    })

    it('maps folders correctly', async () => {
      const files = [
        {
          id: 'folder1',
          name: 'My Folder',
          mimeType: 'application/vnd.google-apps.folder',
          parents: ['root']
        }
      ]

      const fetchMock = mockFetchQueue([driveFileResponse(files)])

      const provider = makeProvider(fetchMock)
      const items = await collectItems<FileResource | FolderResource>(
        provider.listFolder('root')
      )

      expect(items).toHaveLength(1)
      const folder = items[0] as FolderResource
      expect(folder.id).toBe('folder1')
      expect(folder.name).toBe('My Folder')
      expect(folder.parentId).toBe('root')
      expect('size' in folder).toBe(false)
    })

    it('records the answer Drive gave beside what was read from it', async () => {
      const logs = createLogRecorder()
      configureSync({
        sinks: { logs: logs.sink },
        loggers: [
          { category: ['logtape', 'meta'], sinks: [] },
          { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
        ]
      })
      const provider = makeProvider(
        mockFetchQueue([
          driveFileResponse([
            {
              id: 'file1',
              name: 'notes.txt',
              mimeType: 'text/plain',
              size: '1024',
              modifiedTime: '2025-01-01T00:00:00Z',
              parents: ['root']
            }
          ])
        ])
      )

      await collectItems(provider.listFolder('root'))
      resetSync()

      // Drive sends a length as JSON text, and the review screen shows a number:
      // the record keeps both, so a field that came out wrong names its source.
      const answer = logs.filter({
        category: 'sozos.cloud.google-drive',
        level: 'debug'
      })
      expect(answer).toHaveLength(1)
      expect(answer[0]?.properties.source).toContain('size="1024"')
      expect(answer[0]?.properties.read).toContain('size=1024')
    })

    it('records the export a Google Doc was listed as', async () => {
      const logs = createLogRecorder()
      configureSync({
        sinks: { logs: logs.sink },
        loggers: [
          { category: ['logtape', 'meta'], sinks: [] },
          { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
        ]
      })
      const provider = makeProvider(
        mockFetchQueue([
          driveFileResponse([
            {
              id: 'doc1',
              name: 'Quarterly plan',
              mimeType: 'application/vnd.google-apps.document',
              modifiedTime: '2025-01-01T00:00:00Z',
              parents: ['root']
            }
          ])
        ])
      )

      await collectItems(provider.listFolder('root'))
      resetSync()

      // The listing's own request is recorded under `.http` by the client, the
      // entry itself at debug, and the end of the walk at info; this is about the
      // one the conversion makes, so none of those are counted.
      expect(
        logs.filter({
          category: 'sozos.cloud.google-drive',
          level: 'info',
          message: /is imported as its export/
        })
      ).toHaveLength(1)
      logs.assertLogged({
        category: 'sozos.cloud.google-drive',
        level: 'info',
        message: /is imported as its export/,
        properties: { id: 'doc1', form: '.docx', label: 'Google Doc' }
      })
    })

    it('lists a Google Doc as the document it will become', async () => {
      const files = [
        {
          id: 'doc1',
          name: 'Quarterly plan',
          mimeType: 'application/vnd.google-apps.document',
          modifiedTime: '2025-01-01T00:00:00Z',
          version: '7',
          parents: ['root']
        },
        {
          id: 'real1',
          name: 'real.pdf',
          mimeType: 'application/pdf',
          size: '500',
          modifiedTime: '2025-01-01T00:00:00Z',
          parents: ['root']
        }
      ]

      const provider = makeProvider(mockFetchQueue([driveFileResponse(files)]))
      const items = await collectItems<FileResource | FolderResource>(
        provider.listFolder('root')
      )
      const document = items.find((item) => item.id === 'doc1') as FileResource

      expect(items).toHaveLength(2)
      expect(document.name).toBe('Quarterly plan.docx')
      expect(document.path).toBe('/Quarterly plan.docx')
      expect(document.mimeType).toBe(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      )
      // Google's own export ceiling: a bound the conversion cannot exceed.
      expect(document.size).toBe(10 * 1024 * 1024)
      expect(document.converted).toEqual({
        from: 'application/vnd.google-apps.document',
        label: 'Google Doc'
      })
      expect(document.revision).toBe('7')
      // The document has no stored hash: its export is hashed instead.
      expect(document.hash).toBeUndefined()
    })

    it('names a document Drive cannot export instead of leaving a silent gap', async () => {
      const files = [
        {
          id: 'form1',
          name: 'Survey',
          mimeType: 'application/vnd.google-apps.form',
          parents: ['root']
        },
        {
          id: 'real1',
          name: 'real.pdf',
          mimeType: 'application/pdf',
          size: '500',
          parents: ['root']
        }
      ]
      const unsupported: string[] = []

      const items = await collectItems<FileResource | FolderResource>(
        makeProvider(mockFetchQueue([driveFileResponse(files)])).listFolder(
          'root',
          '',
          (message) => unsupported.push(message)
        )
      )

      expect(items.map((item) => item.name)).toEqual(['real.pdf'])
      expect(unsupported).toEqual([expect.stringContaining('Google Form')])
      expect(unsupported[0]).toContain('Survey')
    })

    it('keeps the stored file when a conversion would take its name', async () => {
      // Drive allows both a Doc `Budget` and a stored `Budget.docx`; the stored
      // one is what the person sees, so it keeps the name.
      const files = [
        {
          id: 'doc1',
          name: 'Budget',
          mimeType: 'application/vnd.google-apps.document',
          parents: ['root']
        },
        {
          id: 'file1',
          name: 'Budget.docx',
          mimeType:
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: '12',
          parents: ['root']
        }
      ]
      const unsupported: string[] = []

      const items = await collectItems<FileResource | FolderResource>(
        makeProvider(mockFetchQueue([driveFileResponse(files)])).listFolder(
          'root',
          '',
          (message) => unsupported.push(message)
        )
      )

      expect(items.map((item) => item.id)).toEqual(['file1'])
      expect(unsupported).toEqual([
        expect.stringContaining('already has a file with that name')
      ])
    })

    it('keeps listing when one name cannot become a destination path', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      // Drive allows a slash in a name; a reviewed path cannot carry one.
      const files = [
        {
          id: 'a',
          name: 'IMG_1.jpeg',
          mimeType: 'image/jpeg',
          size: '10',
          parents: ['root']
        },
        {
          id: 'bad',
          name: 'Screenshot 2026/06/07.jpeg',
          mimeType: 'image/jpeg',
          size: '20',
          parents: ['root']
        },
        {
          id: 'b',
          name: 'IMG_2.jpeg',
          mimeType: 'image/jpeg',
          size: '30',
          parents: ['root']
        }
      ]
      const provider = makeProvider(mockFetchQueue([driveFileResponse(files)]))
      const unsupported: string[] = []

      const items = await collectItems<FileResource | FolderResource>(
        provider.listFolder('root', '', (message) => unsupported.push(message))
      )

      expect(items.map((item) => item.name)).toEqual([
        'IMG_1.jpeg',
        'IMG_2.jpeg'
      ])
      expect(unsupported).toHaveLength(1)
      expect(unsupported[0]).toContain('Screenshot 2026/06/07.jpeg')
      expect(unsupported[0]).toContain('destination path')
      // The message went to the caller: a library returns its diagnostics, and this
      // test reads them there.
      expect(warnSpy).not.toHaveBeenCalled()
      warnSpy.mockRestore()
    })

    it('still refuses a bad name when no caller can report it', async () => {
      // Silence here would hide a file the person asked to import.
      const files = [
        {
          id: 'bad',
          name: 'a/b.jpeg',
          mimeType: 'image/jpeg',
          size: '20',
          parents: ['root']
        }
      ]
      const provider = makeProvider(mockFetchQueue([driveFileResponse(files)]))
      const recorder = createLogRecorder()
      configureSync({
        sinks: { test: recorder.sink },
        loggers: [
          {
            category: ['sozos', 'cloud', 'google-drive'],
            sinks: ['test'],
            lowestLevel: 'debug'
          },
          { category: ['logtape', 'meta'], sinks: [] }
        ]
      })

      await expect(collectItems(provider.listFolder('root'))).rejects.toThrow(
        'Unsupported or ambiguous source path component'
      )
      // The failure carries the kind of problem, not which file has it, and a screen
      // that shows an empty drive cannot say either. The log names the item.
      const named = recorder.records.find((record) =>
        record.message
          .join('')
          .includes('could not be named as a destination path')
      )
      expect(named?.properties).toMatchObject({
        id: 'bad',
        name: '"a/b.jpeg"'
      })
      resetSync()
    })
  })

  describe('readFile', () => {
    it('returns a ReadableStream', async () => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]))
          controller.close()
        }
      })

      const fetchMock = mockFetchQueue([new Response(body, { status: 200 })])

      const provider = makeProvider(fetchMock)
      const stream = await provider.readFile('file1')

      expect(stream).toBeInstanceOf(ReadableStream)
      const [call] = fetchMock.mock.calls as unknown as [Request][]
      if (!call) throw new Error('no request recorded')
      expect(call[0].url).toContain(
        '/files/file1?alt=media&supportsAllDrives=true'
      )
      expect(call[0].headers.get('Authorization')).toBe('Bearer test-token')
    })

    it('sends range header when range provided', async () => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1]))
          controller.close()
        }
      })

      const fetchMock = mockFetchQueue([new Response(body, { status: 200 })])

      const provider = makeProvider(fetchMock)
      await provider.readFile('file1', { start: 0, end: 99 })

      const [call] = fetchMock.mock.calls as unknown as [Request][]
      if (!call) throw new Error('no request recorded')
      expect(call[0].headers.get('Range')).toBe('bytes=0-99')
    })

    it('throws on non-ok response', async () => {
      const fetchMock = mockFetchQueue([
        new Response('forbidden', { status: 403 })
      ])

      const provider = makeProvider(fetchMock)
      await expect(provider.readFile('file1')).rejects.toThrow(
        'Drive download failed: 403'
      )
    })
  })

  describe('getMetadata', () => {
    it('returns FileResource for a file resource', async () => {
      const fileResource = {
        id: 'f1',
        name: 'doc.pdf',
        mimeType: 'application/pdf',
        size: '1024',
        modifiedTime: '2025-06-01T12:00:00Z',
        md5Checksum: 'hash1',
        parents: ['parent1']
      }

      const fetchMock = mockFetchQueue([jsonResponse(fileResource)])

      const provider = makeProvider(fetchMock)
      const meta = await provider.getMetadata('f1')

      expect(meta.id).toBe('f1')
      expect(meta.name).toBe('doc.pdf')
      expect(meta.mimeType).toBe('application/pdf')
      expect(meta.hash).toBe('hash1')
      expect(meta.parentId).toBe('parent1')
    })

    it('preserves absent or invalid modification time rather than inventing an epoch date', async () => {
      for (const modifiedTime of [undefined, 'not-a-date']) {
        const provider = makeProvider(
          mockFetchQueue([
            jsonResponse({
              id: 'f1',
              name: 'photo.png',
              mimeType: 'image/png',
              size: '12',
              modifiedTime,
              parents: ['root']
            })
          ])
        )
        // oxlint-disable-next-line no-await-in-loop
        expect((await provider.getMetadata('f1')).modifiedTime).toBeNull()
      }
    })

    it('describes a document as the file it will become', async () => {
      const docResource = {
        id: 'doc1',
        name: 'My Doc',
        mimeType: 'application/vnd.google-apps.document',
        modifiedTime: '2025-01-01T00:00:00Z',
        version: '3',
        parents: ['root']
      }

      const meta = await makeProvider(
        mockFetchQueue([jsonResponse(docResource)])
      ).getMetadata('doc1')

      expect(meta.name).toBe('My Doc.docx')
      expect(meta.mimeType).toBe(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      )
      expect(meta.converted?.label).toBe('Google Doc')
      expect(meta.revision).toBe('3')
    })

    it('still refuses a Workspace type Drive cannot export', async () => {
      const formResource = {
        id: 'form1',
        name: 'Survey',
        mimeType: 'application/vnd.google-apps.form',
        parents: ['root']
      }

      await expect(
        makeProvider(mockFetchQueue([jsonResponse(formResource)])).getMetadata(
          'form1'
        )
      ).rejects.toThrow('is not a file or was filtered')
    })
  })

  describe('documents converted on demand', () => {
    it('measures a converted document once and reuses those bytes to read it', async () => {
      const fetchMock = mockFetchQueue([
        jsonResponse({
          id: 'doc1',
          mimeType: 'application/vnd.google-apps.document'
        }),
        new Response(new Uint8Array([1, 2, 3, 4, 5]))
      ])
      const provider = makeProvider(fetchMock)

      expect(await provider.measureFile('doc1')).toBe(5)

      const [typeRequest] = fetchMock.mock.calls[0] as unknown as [Request]
      expect(new URL(typeRequest.url).pathname).toBe('/drive/v3/files/doc1')
      const [exportRequest] = fetchMock.mock.calls[1] as unknown as [Request]
      const exportUrl = new URL(exportRequest.url)
      expect(exportUrl.pathname).toBe('/drive/v3/files/doc1/export')
      expect(exportUrl.searchParams.get('mimeType')).toBe(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      )

      expect([...(await streamBytes(await provider.readFile('doc1')))]).toEqual(
        [1, 2, 3, 4, 5]
      )
      // Review measured it; the write does not download it a second time.
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('renders the same document as a spreadsheet when that is what it is', async () => {
      const fetchMock = mockFetchQueue([
        jsonResponse({
          id: 'sheet1',
          mimeType: 'application/vnd.google-apps.spreadsheet'
        }),
        new Response(new Uint8Array([7]))
      ])
      await makeProvider(fetchMock).measureFile('sheet1')
      const [request] = fetchMock.mock.calls[1] as unknown as [Request]
      expect(new URL(request.url).searchParams.get('mimeType')).toBe(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      )
    })

    it('explains the export size limit instead of reporting a status code', async () => {
      const fetchMock = mockFetchQueue([
        jsonResponse({
          id: 'doc1',
          mimeType: 'application/vnd.google-apps.document'
        }),
        jsonResponse(
          { error: { errors: [{ reason: 'exportSizeLimitExceeded' }] } },
          403
        )
      ])

      await expect(makeProvider(fetchMock).measureFile('doc1')).rejects.toThrow(
        /10 MB export limit/
      )
    })

    it('converts a document it is asked to read before review has seen it', async () => {
      const fetchMock = mockFetchQueue([
        jsonResponse(
          { error: { errors: [{ reason: 'fileNotDownloadable' }] } },
          403
        ),
        jsonResponse({
          id: 'doc1',
          mimeType: 'application/vnd.google-apps.document'
        }),
        new Response(new Uint8Array([9]))
      ])

      const bytes = await streamBytes(
        await makeProvider(fetchMock).readFile('doc1')
      )

      expect([...bytes]).toEqual([9])
      const [exportRequest] = fetchMock.mock.calls[2] as unknown as [Request]
      expect(new URL(exportRequest.url).pathname).toBe(
        '/drive/v3/files/doc1/export'
      )
    })

    it('offers documents in account search as the files they will become', async () => {
      const fetchMock = mockFetchQueue([
        driveFileResponse([
          {
            id: 'doc1',
            name: 'Plan',
            mimeType: 'application/vnd.google-apps.document',
            parents: ['root']
          }
        ]),
        jsonResponse({
          id: 'doc1',
          name: 'Plan',
          mimeType: 'application/vnd.google-apps.document',
          version: '2',
          parents: ['root']
        })
      ])

      const found = await collectItems(
        makeProvider(fetchMock).searchFiles('plan')
      )

      expect(found.map((file) => file.path)).toEqual(['/Plan.docx'])
    })
  })

  describe('OAuth', () => {
    it('refuses to open a sign-in window while a copy is running', async () => {
      // Google Identity Services will put an account window on screen from inside
      // a fetch. Mid-import that interrupts the copy, and an unanswered window
      // hangs it, so a transfer turns interaction off and gets an answer.
      const initTokenClient = vi
        .fn()
        .mockReturnValue({ requestAccessToken: vi.fn() })
      vi.stubGlobal('google', { accounts: { oauth2: { initTokenClient } } })
      const provider = new GoogleDriveProvider({ clientId: 'test-client-id' })
      provider.allowInteractiveAuth(false)
      await expect(provider.refreshAuth()).rejects.toThrow(
        'Your Google Drive sign-in has expired. Reconnect Google Drive, then continue the import.'
      )
      expect(initTokenClient).not.toHaveBeenCalled()
      // Asking again after the run is allowed: the gate closes and reopens.
      provider.allowInteractiveAuth(true)
      const pending = provider.refreshAuth()
      initTokenClient.mock.calls[0]![0].callback({
        access_token: 'renewed',
        expires_in: 3600,
        scope: 'https://www.googleapis.com/auth/drive.readonly'
      })
      await expect(pending).resolves.toMatchObject({ accessToken: 'renewed' })
    })

    it('authenticate requests token with consent prompt', async () => {
      const requestAccessToken = vi.fn()
      const initTokenClient = vi.fn().mockReturnValue({ requestAccessToken })

      vi.stubGlobal('google', {
        accounts: {
          oauth2: { initTokenClient }
        }
      })

      const provider = new GoogleDriveProvider({
        clientId: 'test-client-id'
      })

      const authenticatePromise = provider.authenticate()
      const callback = initTokenClient.mock.calls[0]![0]!.callback
      callback({
        access_token: 'new-token',
        expires_in: 3600,
        scope: 'https://www.googleapis.com/auth/drive.readonly'
      })

      const session = await authenticatePromise
      expect(session.accessToken).toBe('new-token')
      expect(initTokenClient).toHaveBeenCalledWith(
        expect.objectContaining({
          client_id: 'test-client-id',
          prompt: 'consent'
        })
      )
      expect(requestAccessToken).toHaveBeenCalled()
    })

    it('stops waiting when the sign-in is cancelled, and a late token does not connect', async () => {
      const requestAccessToken = vi.fn()
      const initTokenClient = vi.fn().mockReturnValue({ requestAccessToken })

      vi.stubGlobal('google', {
        accounts: {
          oauth2: { initTokenClient }
        }
      })

      const provider = new GoogleDriveProvider({
        clientId: 'test-client-id'
      })

      const controller = new AbortController()
      const pending = provider.authenticate(controller.signal)
      controller.abort()

      await expect(pending).rejects.toThrow('Sign-in cancelled')

      // The window the person closed answers anyway; the drive stays unconnected.
      initTokenClient.mock.calls[0]![0]!.callback({
        access_token: 'late-token',
        expires_in: 3600,
        scope: 'https://www.googleapis.com/auth/drive.readonly'
      })
      const fetchMock = vi.fn(async () => new Response(null, { status: 500 }))
      vi.stubGlobal('fetch', fetchMock)
      await expect(collectItems(provider.listFolder('root'))).rejects.toThrow()
      expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('late-token')
    })

    it('refreshAuth requests token with empty prompt for silent refresh', async () => {
      const requestAccessToken = vi.fn()
      const initTokenClient = vi.fn().mockReturnValue({ requestAccessToken })

      vi.stubGlobal('google', {
        accounts: {
          oauth2: { initTokenClient }
        }
      })

      const provider = new GoogleDriveProvider({
        clientId: 'test-client-id'
      })

      provider.restoreSession({
        accessToken: 'old-token',
        expiresAt: Date.now() - 1000,
        scopes: ['https://www.googleapis.com/auth/drive.readonly']
      })

      const refreshPromise = provider.refreshAuth()
      const callback = initTokenClient.mock.calls[0]![0]!.callback

      callback({
        access_token: 'refreshed-token',
        expires_in: 3600,
        scope: 'https://www.googleapis.com/auth/drive.readonly'
      })

      const session = await refreshPromise
      expect(session.accessToken).toBe('refreshed-token')
      expect(initTokenClient).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: ''
        })
      )
    })

    it('tells a reloading app that a lapsed token can be renewed in place', () => {
      const provider = new GoogleDriveProvider({ clientId: 'test-client-id' })
      // Same contract as MSAL's cached account: the app may hand a stale session
      // back, and it promises no survival of a Google sign-out. Without a client
      // secret, a refresh token cannot be issued.
      expect(provider.renewsFromCache).toBe(true)
    })

    it('rejects on OAuth error', async () => {
      const requestAccessToken = vi.fn()
      const initTokenClient = vi.fn().mockReturnValue({ requestAccessToken })

      vi.stubGlobal('google', {
        accounts: {
          oauth2: { initTokenClient }
        }
      })

      const provider = new GoogleDriveProvider({
        clientId: 'test-client-id'
      })

      const authenticatePromise = provider.authenticate()
      const callback = initTokenClient.mock.calls[0]![0]!.callback

      callback({ error: 'access_denied' })

      await expect(authenticatePromise).rejects.toThrow(
        'OAuth error: access_denied'
      )
    })

    it('rejects on error_callback when popup is closed', async () => {
      const requestAccessToken = vi.fn()
      const initTokenClient = vi.fn().mockReturnValue({ requestAccessToken })

      vi.stubGlobal('google', {
        accounts: {
          oauth2: { initTokenClient }
        }
      })

      const provider = new GoogleDriveProvider({
        clientId: 'test-client-id'
      })

      const authenticatePromise = provider.authenticate()
      const errorCallback = initTokenClient.mock.calls[0]![0]!.error_callback

      errorCallback({ type: 'popup_closed' })

      // The one event Google reports about the window is the person closing it,
      // and that is a cancellation, not a library error to show.
      await expect(authenticatePromise).rejects.toThrow('Sign-in cancelled')
    })

    it('rejects on error_callback with message', async () => {
      const requestAccessToken = vi.fn()
      const initTokenClient = vi.fn().mockReturnValue({ requestAccessToken })

      vi.stubGlobal('google', {
        accounts: {
          oauth2: { initTokenClient }
        }
      })

      const provider = new GoogleDriveProvider({
        clientId: 'test-client-id'
      })

      const authenticatePromise = provider.authenticate()
      const errorCallback = initTokenClient.mock.calls[0]![0]!.error_callback

      errorCallback({
        type: 'popup_failed',
        message: 'Popup window could not be opened'
      })

      await expect(authenticatePromise).rejects.toThrow(
        'OAuth error: popup_failed - Popup window could not be opened'
      )
    })
  })

  describe('gdrivePlugin', () => {
    it('creates a GoogleDriveProvider with config', () => {
      const provider = gdrivePlugin.create({ clientId: 'my-id' })
      expect(provider.name).toBe('google-drive')
    })

    it('throws without clientId', () => {
      expect(() => gdrivePlugin.create()).toThrow('clientId')
      expect(() => gdrivePlugin.create({})).toThrow('clientId')
    })

    it('has correct plugin name', () => {
      expect(gdrivePlugin.name).toBe('google-drive')
    })
  })
})

it('preserves reviewed selected-root ancestry and qualifies optional MD5', async () => {
  const provider = makeProvider(
    vi.fn(async () =>
      driveFileResponse([
        {
          id: 'f',
          name: 'same.bin',
          mimeType: 'application/octet-stream',
          size: '1',
          md5Checksum: 'RawMd5'
        }
      ])
    )
  )
  const items = await collectItems(
    provider.listFolder('selected', 'left/nested')
  )
  expect(items[0]).toMatchObject({
    path: '/left/nested/same.bin',
    checksums: [{ algorithm: 'md5', value: 'RawMd5', encoding: 'hex' }]
  })
})

it('keeps the My Drive root alias in the binding while verifying the actual namespace', async () => {
  const fetchMock = vi.fn(async (input: string | URL | Request) =>
    new Request(input).url.includes('/about?')
      ? jsonResponse({ user: { permissionId: 'principal' } })
      : jsonResponse({
          id: 'actual-root-id',
          mimeType: 'application/vnd.google-apps.folder'
        })
  )
  expect(await makeProvider(fetchMock).describe('root')).toEqual({
    adapter: 'google-drive',
    deployment: 'https://www.googleapis.com/drive/v3',
    principal: 'principal',
    namespace: 'actual-root-id',
    root: 'root'
  })
})

it('still recognizes saved imports bound to the previous actual My Drive root ID', async () => {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(new Request(input).url)
    if (url.pathname.endsWith('/about'))
      return jsonResponse({ user: { permissionId: 'principal' } })
    if (url.pathname.endsWith('/files/readme'))
      return jsonResponse({
        id: 'readme',
        name: 'README.md',
        mimeType: 'text/markdown',
        size: '4',
        parents: ['actual-root-id']
      })
    return jsonResponse({
      id: 'actual-root-id',
      mimeType: 'application/vnd.google-apps.folder'
    })
  })
  const provider = makeProvider(fetchMock)
  expect((await provider.describe('actual-root-id')).root).toBe(
    'actual-root-id'
  )
  expect(
    await provider.getMetadata('readme', '', 'actual-root-id')
  ).toMatchObject({ path: '/README.md', parentId: 'actual-root-id' })
})

it('binds Drive authenticated permissionId and actual selected root, not email/owner labels', async () => {
  const fetchMock = vi.fn(async (input: string | URL | Request) =>
    new Request(input).url.includes('/about?')
      ? jsonResponse({
          user: { permissionId: 'principal', emailAddress: 'not-identity' }
        })
      : jsonResponse({
          id: new Request(input).url.includes('/selected?')
            ? 'selected'
            : 'actual-root',
          mimeType: 'application/vnd.google-apps.folder'
        })
  )
  expect(await makeProvider(fetchMock).describe('selected')).toEqual({
    adapter: 'google-drive',
    deployment: 'https://www.googleapis.com/drive/v3',
    principal: 'principal',
    namespace: 'actual-root',
    root: 'selected'
  })
})

it('rejects same-directory duplicate paths instead of flattening or overwriting', async () => {
  const provider = makeProvider(
    vi.fn(async () =>
      driveFileResponse([
        { id: 'a', name: 'same', mimeType: 'text/plain' },
        { id: 'b', name: 'same', mimeType: 'text/plain' }
      ])
    )
  )
  await expect(collectItems(provider.listFolder('root'))).rejects.toThrow(
    'ambiguous'
  )
})

it('preserves same basenames in distinct folders and rebases a selected root', async () => {
  let sequence = 0
  const provider = makeProvider(
    vi.fn(async () =>
      driveFileResponse([
        { id: `file-${++sequence}`, name: 'same', mimeType: 'text/plain' }
      ])
    )
  )
  expect(
    (await collectItems(provider.listFolder('left-id', 'left')))[0]?.path
  ).toBe('/left/same')
  expect(
    (await collectItems(provider.listFolder('right-id', 'right')))[0]?.path
  ).toBe('/right/same')
  const file = (
    await collectItems(provider.listFolder('selected-subroot'))
  )[0] as FileResource
  expect(file.path).toBe('/same')
  expect(file.checksums).toBeUndefined()
})
for (const response of [{ user: { emailAddress: 'label-only' } }, null])
  it('refuses missing/failed Drive authenticated principal evidence', async () => {
    const provider = makeProvider(
      vi.fn(async (input) =>
        new Request(input).url.includes('/about?')
          ? jsonResponse(response, response === null ? 403 : 200)
          : jsonResponse({
              id: 'root',
              mimeType: 'application/vnd.google-apps.folder'
            })
      )
    )
    await expect(provider.describe('root')).rejects.toThrow()
  })

it('does not expose malformed authenticated identity fields as a usable binding', async () => {
  const provider = makeProvider(
    vi.fn(async (input) =>
      jsonResponse(
        new Request(input).url.includes('/about?')
          ? { user: { permissionId: 7 } }
          : { id: 'root', mimeType: 'application/vnd.google-apps.folder' }
      )
    )
  )
  await expect(provider.describe('root')).rejects.toThrow()
})

it('derives refreshed hierarchy from current folder IDs to selected root, not saved labels', async () => {
  const provider = makeProvider(
    vi.fn(async (input) =>
      jsonResponse(
        new Request(input).url.includes('/files/f?')
          ? { id: 'f', name: 'a', mimeType: 'text/plain', parents: ['parent'] }
          : {
              id: 'parent',
              name: 'current',
              mimeType: 'application/vnd.google-apps.folder',
              parents: ['selected']
            }
      )
    )
  )
  expect((await provider.getMetadata('f', 'old-label', 'selected')).path).toBe(
    '/current/a'
  )
})

describe('Google Drive edge cases from review', () => {
  const folder = (id: string, name: string, parent: string) => ({
    id,
    name,
    mimeType: 'application/vnd.google-apps.folder',
    parents: [parent]
  })

  it('cuts a range out of a document export', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(new Request(input).url)
      if (url.pathname.endsWith('/export'))
        return new Response(Uint8Array.from([10, 20, 30, 40, 50]))
      // A Workspace document has no bytes of its own, which is what sends the read
      // to the export path.
      if (url.searchParams.get('alt') === 'media')
        return new Response('fileNotDownloadable', { status: 403 })
      return jsonResponse({
        id: 'doc1',
        name: 'Notes',
        mimeType: 'application/vnd.google-apps.document'
      })
    })
    const bytes = await streamBytes(
      await makeProvider(fetchMock).readFile('doc1', { start: 1, end: 3 })
    )
    expect([...bytes]).toEqual([20, 30, 40])
  })

  it('reports a converted document that would replace a stored file on a later page', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(new Request(input).url)
      const pageToken = url.searchParams.get('pageToken')
      if (!pageToken)
        return driveFileResponse(
          [
            {
              id: 'doc1',
              name: 'Notes',
              mimeType: 'application/vnd.google-apps.document',
              parents: ['root']
            }
          ],
          'page-2'
        )
      return driveFileResponse([
        {
          id: 'stored',
          name: 'Notes.docx',
          mimeType:
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: '9',
          parents: ['root']
        }
      ])
    })
    const skipped: string[] = []
    const entries = await collectItems(
      makeProvider(fetchMock).listFolder('root', '', (message) =>
        skipped.push(message)
      )
    )
    expect(entries.map((entry) => entry.path)).toEqual(['/Notes.docx'])
    expect(skipped).toHaveLength(1)
    expect(skipped[0]).toContain('already has a file with that name')
  })

  it('refuses two search results that would land on one destination path', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(new Request(input).url)
      if (url.pathname === '/drive/v3/files/root')
        return jsonResponse({
          id: 'actual-root',
          mimeType: 'application/vnd.google-apps.folder'
        })
      if (url.pathname === '/drive/v3/files/clips')
        return jsonResponse(folder('clips', 'Clips', 'actual-root'))
      if (url.pathname.includes('/drive/v3/files/'))
        return jsonResponse({
          id: url.pathname.split('/').pop(),
          name: 'dup.txt',
          mimeType: 'text/plain',
          size: '4',
          parents: ['clips']
        })
      return driveFileResponse([
        {
          id: 'one',
          name: 'dup.txt',
          mimeType: 'text/plain',
          size: '4',
          parents: ['clips']
        },
        {
          id: 'two',
          name: 'dup.txt',
          mimeType: 'text/plain',
          size: '4',
          parents: ['clips']
        }
      ])
    })
    await expect(
      collectItems(makeProvider(fetchMock).searchFiles('dup'))
    ).rejects.toThrow('Duplicate Drive search result path')
  })

  it('reads the My Drive root after a renewal instead of comparing tokens', async () => {
    const holder: { provider?: GoogleDriveProvider } = {}
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(new Request(input).url)
      if (url.pathname === '/drive/v3/files/root') {
        // A renewal lands between the request and the answer, on this instance.
        holder.provider?.restoreSession({
          accessToken: 'renewed-token',
          expiresAt: Date.now() + 3600_000,
          scopes: ['https://www.googleapis.com/auth/drive.readonly']
        })
        return jsonResponse({
          id: 'actual-root',
          mimeType: 'application/vnd.google-apps.folder'
        })
      }
      return driveFileResponse([
        {
          id: 'readme',
          name: 'README.md',
          mimeType: 'text/markdown',
          size: '4',
          parents: ['actual-root']
        }
      ])
    })
    holder.provider = makeProvider(fetchMock)
    const entries = await collectItems(holder.provider.listFolder('root'))
    expect(entries.map((entry) => entry.path)).toEqual(['/README.md'])
  })

  it('skips a trashed search hit instead of ending the search', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(new Request(input).url)
      if (url.pathname === '/drive/v3/files/root')
        return jsonResponse({
          id: 'actual-root',
          mimeType: 'application/vnd.google-apps.folder'
        })
      if (url.pathname === '/drive/v3/files/clips')
        return jsonResponse(folder('clips', 'Clips', 'actual-root'))
      if (url.pathname === '/drive/v3/files/gone')
        return jsonResponse({
          id: 'gone',
          name: 'gone.txt',
          mimeType: 'text/plain',
          size: '4',
          parents: ['clips'],
          trashed: true
        })
      if (url.pathname === '/drive/v3/files/kept')
        return jsonResponse({
          id: 'kept',
          name: 'kept.txt',
          mimeType: 'text/plain',
          size: '4',
          parents: ['clips']
        })
      return driveFileResponse([
        {
          id: 'gone',
          name: 'gone.txt',
          mimeType: 'text/plain',
          size: '4',
          parents: ['clips']
        },
        {
          id: 'kept',
          name: 'kept.txt',
          mimeType: 'text/plain',
          size: '4',
          parents: ['clips']
        }
      ])
    })
    const found = await collectItems(makeProvider(fetchMock).searchFiles('txt'))
    expect(found.map((entry) => entry.path)).toEqual(['/Clips/kept.txt'])
  })

  it('refuses a file that is in the trash', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        id: 'doc1',
        name: 'Notes',
        mimeType: 'text/plain',
        size: '4',
        parents: ['root'],
        trashed: true
      })
    )
    await expect(makeProvider(fetchMock).getMetadata('doc1')).rejects.toThrow(
      'trash'
    )
  })
})

it('refuses a listing that Drive could not complete', async () => {
  const fetchMock = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          incompleteSearch: true,
          files: [
            {
              id: 'readme',
              name: 'README.md',
              mimeType: 'text/markdown',
              size: '4',
              parents: ['root']
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
  )
  await expect(
    collectItems(makeProvider(fetchMock as never).listFolder('folder-1'))
  ).rejects.toThrow('incomplete')
  const [request] = fetchMock.mock.calls[0] as unknown as [Request]
  expect(new URL(request.url).searchParams.get('fields')).toContain(
    'incompleteSearch'
  )
})

it('reports a converted-name collision as an error when nobody is listening', async () => {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(new Request(input).url)
    const pageToken = url.searchParams.get('pageToken')
    if (!pageToken)
      return driveFileResponse(
        [
          {
            id: 'doc1',
            name: 'Notes',
            mimeType: 'application/vnd.google-apps.document',
            parents: ['root']
          }
        ],
        'page-2'
      )
    return driveFileResponse([
      {
        id: 'stored',
        name: 'Notes.docx',
        mimeType:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size: '9',
        parents: ['root']
      }
    ])
  })
  await expect(
    collectItems(makeProvider(fetchMock).listFolder('root'))
  ).rejects.toThrow('would replace it')
})

it('names two converted documents that would land on one path', async () => {
  const fetchMock = vi.fn(async () =>
    driveFileResponse([
      {
        id: 'doc1',
        name: 'Notes',
        mimeType: 'application/vnd.google-apps.document',
        parents: ['root']
      },
      {
        id: 'doc2',
        name: 'Notes',
        mimeType: 'application/vnd.google-apps.document',
        parents: ['root']
      }
    ])
  )
  const skipped: string[] = []
  await expect(
    collectItems(
      makeProvider(fetchMock).listFolder('root', '', (message) =>
        skipped.push(message)
      )
    )
  ).rejects.toThrow()
  // The second is a duplicate of the first, not a stored file the export would replace.
  expect(skipped.join(' ')).not.toContain('already has a file')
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
  const fetchMock = mockFetchQueue([driveFileResponse([])])
  await collectItems(makeProvider(fetchMock).listFolder('root'))

  logs.assertLogged({
    category: 'sozos.cloud.google-drive.http',
    level: 'debug'
  })
  expect(logs.filter({ category: /^sozos\.cloud\.http$/ })).toHaveLength(0)
})

it('says what a root listing was asked for and what came back', async () => {
  const logs = createLogRecorder()
  configureSync({
    sinks: { recorder: logs.sink },
    loggers: [
      { category: ['logtape', 'meta'], sinks: [] },
      { category: ['sozos'], lowestLevel: 'info', sinks: ['recorder'] }
    ]
  })
  // A folder the drive answered with nothing reads the same on screen as a folder
  // whose every entry was dropped, so the ask and the count are recorded.
  const provider = makeProvider(mockFetchQueue([driveFileResponse([])]))
  await collectItems(provider.listFolder('root'))

  logs.assertLogged({
    category: 'sozos.cloud.google-drive',
    level: 'info',
    properties: { answered: 0, sent: 0, pages: '1 page' }
  })
  expect(
    logs.filter({ category: 'sozos.cloud.google-drive', level: 'info' })[0]
      ?.properties.asked
  ).toBe("'root' in parents and trashed=false and 'me' in owners")
})
