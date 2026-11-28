import { describe, expect, it, vi } from 'vitest'
import type { FileResource } from '@sozos/contracts'
import { inspectSelectedFile, parseCloudTimestamp } from '../media'

const file: FileResource = {
  id: 'source-file',
  name: 'photo.heic',
  path: '/photo.heic',
  parentId: 'root',
  size: 24 as FileResource['size'],
  modifiedTime: null,
  mimeType: null
}
const heic = Uint8Array.from([
  0, 0, 0, 24, 102, 116, 121, 112, 104, 101, 105, 99, 0, 0, 0, 0, 109, 105, 102,
  49, 104, 101, 105, 99
])
const png = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
  0, 0, 1, 8, 2, 0, 0, 0
])
function reader(
  bytes: Uint8Array,
  options?: { ranges?: boolean; cancelled?: (reason?: unknown) => void }
) {
  const readFile = vi.fn(
    async () =>
      new ReadableStream<Uint8Array>(
        {
          start(controller) {
            controller.enqueue(bytes)
            controller.close()
          },
          ...(options?.cancelled ? { cancel: options.cancelled } : {})
        },
        { highWaterMark: 0 }
      )
  )
  return {
    readFile,
    capabilities: { supportsRangeRequests: options?.ranges ?? false }
  }
}

describe('portable source media inspection', () => {
  it('uses bytes rather than a Dropbox photo tag or misleading filename', async () => {
    const source = reader(png, { ranges: true, cancelled: vi.fn() })
    const output = await inspectSelectedFile(
      source,
      {
        ...file,
        name: 'wrong.jpg',
        path: '/wrong.jpg',
        mimeType: 'image/jpeg'
      },
      123
    )
    expect(output).toMatchObject({
      type: 'image/png',
      typeBasis: 'signature',
      createdAt: 123,
      updatedAt: 123,
      timeBasis: 'import-time'
    })
    expect(source.readFile).toHaveBeenCalledWith(
      file.id,
      expect.objectContaining({ start: 0 }),
      expect.anything()
    )
    expect(source.capabilities.supportsRangeRequests).toBe(true)
  })
  it('recognizes HEIC from its signature even when Dropbox has no subtype', async () => {
    expect(await inspectSelectedFile(reader(heic), file, 123)).toMatchObject({
      type: 'image/heic',
      typeBasis: 'signature'
    })
  })
  it.each([
    [
      'portrait.jpg',
      Uint8Array.of(255, 216, 255, 224, 0, 16, 74, 70, 73, 70),
      'image/jpeg'
    ],
    [
      'clip.mp4',
      Uint8Array.of(
        0,
        0,
        0,
        24,
        102,
        116,
        121,
        112,
        105,
        115,
        111,
        109,
        0,
        0,
        0,
        0,
        105,
        115,
        111,
        109
      ),
      'video/mp4'
    ],
    [
      'clip.mov',
      Uint8Array.of(
        0,
        0,
        0,
        24,
        102,
        116,
        121,
        112,
        113,
        116,
        32,
        32,
        0,
        0,
        0,
        0,
        113,
        116,
        32,
        32
      ),
      'video/quicktime'
    ],
    [
      'song.mp3',
      Uint8Array.of(73, 68, 51, 4, 0, 0, 0, 0, 0, 0, 255, 251, 144, 100),
      'audio/mpeg'
    ],
    [
      'manual.pdf',
      Uint8Array.of(37, 80, 68, 70, 45, 49, 46, 55, 10),
      'application/pdf'
    ]
  ] as const)('classifies %s using its bytes', async (name, bytes, type) => {
    expect(
      await inspectSelectedFile(
        reader(bytes),
        { ...file, name, path: `/${name}` },
        123
      )
    ).toMatchObject({ type, typeBasis: 'signature' })
  })
  it('preserves credible text when no magic bytes exist and labels an unknown binary honestly', async () => {
    const source = reader(Uint8Array.of(104, 101, 108, 108, 111))
    expect(
      await inspectSelectedFile(
        source,
        {
          ...file,
          name: 'notes.txt',
          path: '/notes.txt',
          mimeType: 'text/plain'
        },
        123
      )
    ).toMatchObject({ type: 'text/plain', typeBasis: 'reported' })
    expect(
      await inspectSelectedFile(
        source,
        { ...file, name: 'unknown.zzz', path: '/unknown.zzz' },
        123
      )
    ).toMatchObject({ type: 'application/octet-stream', typeBasis: 'unknown' })
  })
  it('does not mistake the ZIP container signature for a precise document type', async () => {
    const source = reader(Uint8Array.of(80, 75, 3, 4, 0, 0, 0, 0, 0, 0))
    expect(
      await inspectSelectedFile(
        source,
        {
          ...file,
          name: 'a.docx',
          path: '/a.docx',
          mimeType:
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        },
        123
      )
    ).toMatchObject({
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      typeBasis: 'reported'
    })
  })
  it('cancels an open stream after a bounded sample', async () => {
    const cancelled = vi.fn()
    const source = {
      capabilities: { supportsRangeRequests: false },
      readFile: vi.fn(
        async () =>
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                controller.enqueue(new Uint8Array(8192))
              },
              cancel: cancelled
            },
            { highWaterMark: 0 }
          )
      )
    }
    await inspectSelectedFile(source, file, 123)
    expect(cancelled).toHaveBeenCalledTimes(1)
  })
  it('cancels a stalled inspection when its signal aborts', async () => {
    const cancelled = vi.fn()
    const source = {
      capabilities: { supportsRangeRequests: false },
      readFile: vi.fn(
        async () => new ReadableStream<Uint8Array>({ cancel: cancelled })
      )
    }
    const controller = new AbortController()
    const result = inspectSelectedFile(source, file, 123, controller.signal)
    controller.abort(new Error('review cancelled'))
    await expect(result).rejects.toThrow('review cancelled')
    expect(cancelled).toHaveBeenCalledTimes(1)
  })
  it('inspects only a bounded sample from a byte stream that otherwise emits a multi-megabyte chunk', async () => {
    const cancelled = vi.fn()
    const source = {
      capabilities: { supportsRangeRequests: false },
      readFile: vi.fn(
        async () =>
          new ReadableStream<Uint8Array>({
            type: 'bytes',
            pull(controller) {
              const request = (controller as ReadableByteStreamController)
                .byobRequest
              if (request) {
                const view = request.view as Uint8Array
                view.set(png)
                request.respond(view.byteLength)
              } else {
                const chunk = new Uint8Array(2 * 1024 * 1024)
                chunk.set(png)
                controller.enqueue(chunk)
              }
            },
            cancel: cancelled
          })
      )
    }
    const result = await inspectSelectedFile(
      source,
      {
        ...file,
        name: 'photo.png',
        path: '/photo.png',
        size: (2 * 1024 * 1024) as FileResource['size']
      },
      123
    )
    expect(result).toMatchObject({ type: 'image/png', typeBasis: 'signature' })
    expect(cancelled).toHaveBeenCalledOnce()
  })
  it('cancels a stalled byte-stream sample when review is aborted', async () => {
    const cancelled = vi.fn()
    const source = {
      capabilities: { supportsRangeRequests: false },
      readFile: vi.fn(
        async () =>
          new ReadableStream<Uint8Array>({ type: 'bytes', cancel: cancelled })
      )
    }
    const controller = new AbortController()
    const result = inspectSelectedFile(source, file, 123, controller.signal)
    controller.abort(new Error('review cancelled'))
    await expect(result).rejects.toThrow('review cancelled')
    expect(cancelled).toHaveBeenCalledOnce()
  })
  it('rejects oversized source chunks instead of retaining an unbounded buffer', async () => {
    await expect(
      inspectSelectedFile(reader(new Uint8Array(1_048_577)), file, 123)
    ).rejects.toThrow('chunk')
  })
  it('returns a stable source date and never treats invalid or missing timestamps as source evidence', () => {
    expect(parseCloudTimestamp('2025-01-01T00:00:00Z')).toBe(1735689600000)
    for (const date of [undefined, '', 'bad', '1970-01-01T00:00:00Z'])
      expect(parseCloudTimestamp(date)).toBeNull()
  })
})

it('stops waiting for a source that never answers the read', async () => {
  const stalled = {
    capabilities: { supportsRangeRequests: false },
    readFile: () => new Promise<ReadableStream<Uint8Array>>(() => {})
  }
  const controller = new AbortController()
  controller.abort()
  await expect(
    inspectSelectedFile(stalled as never, file, 1, controller.signal)
  ).rejects.toThrow()
})

it('measures a converted file when the source can measure it', async () => {
  const measured = {
    capabilities: { supportsRangeRequests: false },
    readFile: vi.fn(),
    measureFile: vi.fn(async () => 99)
  }
  const converted: FileResource = {
    ...file,
    size: 24 as FileResource['size'],
    mimeType: 'application/pdf',
    converted: { from: 'application/vnd.google-apps.document', label: 'PDF' }
  }
  const metadata = await inspectSelectedFile(measured as never, converted, 1000)
  expect(metadata.size).toBe(99)
})

it('cancels a stream that answers only after the inspection was aborted', async () => {
  let cancelled = false
  const late = {
    capabilities: { supportsRangeRequests: false },
    readFile: () =>
      new Promise<ReadableStream<Uint8Array>>((resolve) => {
        setTimeout(
          () =>
            resolve(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new Uint8Array(8))
                },
                cancel() {
                  cancelled = true
                }
              })
            ),
          10
        )
      })
  }
  const controller = new AbortController()
  const pending = inspectSelectedFile(
    late as never,
    file,
    1,
    controller.signal
  ).catch(() => 'aborted')
  controller.abort()
  expect(await pending).toBe('aborted')
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(cancelled).toBe(true)
})

it('refuses a measured length that is not a positive integer', async () => {
  const converted: FileResource = {
    ...file,
    mimeType: 'application/pdf',
    converted: { from: 'application/vnd.google-apps.document', label: 'PDF' }
  }
  const messages = await Promise.all(
    [0, Number.NaN, 1.5].map(async (measured) => {
      const source = {
        capabilities: { supportsRangeRequests: false },
        readFile: vi.fn(),
        measureFile: vi.fn(async () => measured)
      }
      return inspectSelectedFile(source as never, converted, 1000).catch(
        (error: Error) => error.message
      )
    })
  )
  for (const message of messages) expect(message).toContain('positive integer')
})

it('bounds a conversion that never finishes measuring', async () => {
  const source = {
    capabilities: { supportsRangeRequests: false },
    readFile: vi.fn(),
    measureFile: () => new Promise<number>(() => {})
  }
  const converted: FileResource = {
    ...file,
    mimeType: 'application/pdf',
    converted: { from: 'application/vnd.google-apps.document', label: 'PDF' }
  }
  const controller = new AbortController()
  controller.abort()
  await expect(
    inspectSelectedFile(source as never, converted, 1000, controller.signal)
  ).rejects.toThrow()
})

it('plans a converted file whose export has not been measured yet', async () => {
  const converted: FileResource = {
    ...file,
    size: 0 as FileResource['size'],
    mimeType: 'text/markdown',
    converted: { from: 'dropbox-document', label: 'Dropbox Paper doc' }
  }
  const source = {
    capabilities: { supportsRangeRequests: false },
    readFile: vi.fn(),
    measureFile: vi.fn(async () => 12)
  }
  const metadata = await inspectSelectedFile(source as never, converted, 1000)
  expect(metadata.size).toBe(12)
})

it('refuses a converted file whose source cannot state its length', async () => {
  const converted: FileResource = {
    ...file,
    size: 0 as FileResource['size'],
    mimeType: 'text/markdown',
    converted: { from: 'dropbox-document', label: 'Dropbox Paper doc' }
  }
  const source = {
    capabilities: { supportsRangeRequests: false },
    readFile: vi.fn()
  }
  await expect(
    inspectSelectedFile(source as never, converted, 1000)
  ).rejects.toThrow('cannot report its conversion length')
})

it('still refuses a stored file with no bytes', async () => {
  const empty: FileResource = { ...file, size: 0 as FileResource['size'] }
  const source = {
    capabilities: { supportsRangeRequests: false },
    readFile: vi.fn()
  }
  await expect(
    inspectSelectedFile(source as never, empty, 1000)
  ).rejects.toThrow('Empty or invalid')
})

it('does not plan a conversion at the bound its source reported', async () => {
  const converted: FileResource = {
    ...file,
    // The source's own 10 MB bound, not the export's length.
    size: 10_485_760 as FileResource['size'],
    mimeType: 'text/markdown',
    converted: { from: 'google-apps.document', label: 'Google Doc' }
  }
  const source = {
    capabilities: { supportsRangeRequests: false },
    readFile: vi.fn()
  }
  await expect(
    inspectSelectedFile(source as never, converted, 1000)
  ).rejects.toThrow('cannot report its conversion length')
})
