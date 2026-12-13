import { describe, expect, it } from 'vitest'
import { MAX_DEPTH, MAX_FILES, pickedPath, walk, type EntryLike } from '../walk'

/**
 * A directory that answers in pages, the way a browser's reader does: it hands back
 * at most `pageSize` entries per call and an empty page at the end, never a short
 * one by way of a terminator.
 */
function directory(
  fullPath: string,
  children: EntryLike[],
  pageSize = 100
): EntryLike {
  return {
    name: fullPath.slice(fullPath.lastIndexOf('/') + 1),
    fullPath,
    isDirectory: true,
    isFile: false,
    file: () => {
      throw new Error('a directory has no bytes')
    },
    createReader: () => {
      let at = 0
      return {
        readEntries(ok) {
          const page = children.slice(at, at + pageSize)
          at += page.length
          ok(page)
        }
      }
    }
  }
}

function file(fullPath: string, bytes = 'x'): EntryLike {
  return {
    name: fullPath.slice(fullPath.lastIndexOf('/') + 1),
    fullPath,
    isDirectory: false,
    isFile: true,
    file: (ok) =>
      ok(new File([bytes], fullPath.slice(fullPath.lastIndexOf('/') + 1))),
    createReader: () => {
      throw new Error('a file is not a directory')
    }
  }
}

describe('walking what was dropped', () => {
  it('reads every page of a directory, not just the first', async () => {
    const children = Array.from({ length: 250 }, (_, index) =>
      file(`/Many/f${index}.txt`)
    )
    const walked = await walk([directory('/Many', children)], () => {})
    expect(walked.files).toHaveLength(250)
    expect(walked.files.map((entry) => entry.path)).toContain('/Many/f249.txt')
  })

  it('stops at a folder that leads back to one it already read', async () => {
    const loop = directory('/Loop', [])
    const inner: EntryLike = {
      ...directory('/Loop/Again', [loop]),
      fullPath: '/Loop/Again'
    }
    ;(loop as { createReader: () => unknown }).createReader = () => {
      let sent = false
      return {
        readEntries(ok: (entries: EntryLike[]) => void) {
          ok(sent ? [] : [inner])
          sent = true
        }
      }
    }
    const walked = await walk([loop], () => {})
    expect(walked.skipped.map((entry) => entry.path)).toEqual(['/Loop'])
  })

  it('reports a folder it gave up on rather than descending without end', async () => {
    let deepest = file('/Deep/0.txt')
    for (let depth = MAX_DEPTH + 2; depth > 0; depth--)
      deepest = directory(`/Deep${'/x'.repeat(depth)}`, [deepest])
    const walked = await walk([deepest], () => {})
    expect(walked.skipped.length).toBeGreaterThan(0)
    expect(walked.skipped[0]?.reason).toMatch(/too deep/)
  })

  it('reports the files it left behind when the pick is larger than it admits', async () => {
    const children = Array.from({ length: MAX_FILES + 5 }, (_, index) =>
      file(`/Many/f${index}.txt`)
    )
    const walked = await walk([directory('/Many', children, 500)], () => {})
    expect(walked.files).toHaveLength(MAX_FILES)
    expect(walked.skipped).toContainEqual(
      expect.objectContaining({
        path: '/Many',
        reason: expect.stringMatching(/too many/)
      })
    )
  })

  it('names a picked file for where it sat in the chosen folder', () => {
    const nested = new File(['x'], 'a.txt')
    Object.defineProperty(nested, 'webkitRelativePath', {
      value: 'Photos/2024/a.txt'
    })
    expect(pickedPath(nested)).toBe('/Photos/2024/a.txt')
    const single = new File(['x'], 'loose.txt')
    Object.defineProperty(single, 'webkitRelativePath', { value: '' })
    expect(pickedPath(single)).toBe('/loose.txt')
  })
})

describe('reading a pick that is still going', () => {
  it('reports how many files it has read as it goes', async () => {
    const children = Array.from({ length: 250 }, (_, index) =>
      file(`/Many/f${index}.txt`)
    )
    const counts: number[] = []
    await walk([directory('/Many', children)], () => {}, {
      onProgress: (count) => counts.push(count)
    })
    expect(counts).toHaveLength(250)
    expect(counts.at(-1)).toBe(250)
  })

  it('stops when told to, and keeps what it had already read', async () => {
    const children = Array.from({ length: 250 }, (_, index) =>
      file(`/Many/f${index}.txt`)
    )
    const stop = new AbortController()
    const walked = await walk([directory('/Many', children)], () => {}, {
      signal: stop.signal,
      onProgress: (count) => {
        if (count === 10) stop.abort()
      }
    })
    // Ten arrive, and the folder says it was cut short rather than claiming to be
    // the folder it was asked for.
    expect(walked.files).toHaveLength(10)
    expect(walked.skipped.map((entry) => entry.reason)).toContain(
      'reading was stopped before this folder was finished'
    )
  })

  it('names a folder it stopped in, even when that folder was its only page', async () => {
    const stop = new AbortController()
    const walked = await walk(
      [directory('/Photos', [file('/Photos/a.jpg'), file('/Photos/b.jpg')])],
      () => {},
      {
        signal: stop.signal,
        onProgress: (count) => {
          if (count === 1) stop.abort()
        }
      }
    )
    // The folder is a page long, so no later page would ever arrive to notice the
    // stop: the folder is named when the reading ends, not when the next page fails.
    expect(walked.files).toHaveLength(1)
    expect(walked.skipped).toEqual([
      {
        path: '/Photos',
        reason: 'reading was stopped before this folder was finished'
      }
    ])
  })

  it('names a root it never opened when the reading stopped first', async () => {
    const stop = new AbortController()
    stop.abort()
    const walked = await walk(
      [directory('/Music', [file('/Music/a.mp3')])],
      () => {},
      { signal: stop.signal }
    )
    expect(walked.files).toEqual([])
    expect(walked.skipped).toEqual([
      {
        path: '/Music',
        reason: 'reading was stopped before this folder was read'
      }
    ])
  })

  it('stops reading pages the moment it is told to', async () => {
    let pages = 0
    const many = directory(
      '/Many',
      Array.from({ length: 250 }, (_, index) => file(`/Many/f${index}.txt`))
    )
    const reader = many.createReader
    const stop = new AbortController()
    const walked = await walk(
      [
        {
          ...many,
          createReader: () => {
            const inner = reader()
            return {
              readEntries: (ok: (entries: EntryLike[]) => void) => {
                pages += 1
                inner.readEntries(ok)
              }
            }
          }
        }
      ],
      () => {},
      {
        signal: stop.signal,
        onProgress: (count) => {
          if (count === 1) stop.abort()
        }
      }
    )
    // A stopped reading is finished with the drive: asking for the remaining pages
    // keeps the walk unsettled after the press that ended it.
    expect(pages).toBeLessThanOrEqual(2)
    expect(walked.files.length).toBeLessThan(250)
  })
})
