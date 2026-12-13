import { describe, expect, it } from 'vitest'
import {
  conflictCsv,
  CONFLICT_CSV_BOM,
  CONFLICT_CSV_HEADER
} from '@/components/steps/review/conflict-csv'

/** The lines the file holds, without the mark that tells a reader its encoding. */
function lines(csv: string): string[] {
  return csv.replace(CONFLICT_CSV_BOM, '').split('\n')
}

const none = {
  skipped: [],
  replaced: [],
  versioned: [],
  unresolved: [],
  stale: []
}

describe('the conflict list as a file', () => {
  it('writes one line per conflict, with the answer it holds', () => {
    const csv = conflictCsv(
      ['/Photos/a.jpg', '/Photos/b.jpg', '/Archive/c.txt'],
      {
        skipped: ['/Photos/a.jpg'],
        replaced: ['/Photos/b.jpg'],
        versioned: [],
        unresolved: ['/Archive/c.txt']
      }
    )
    // One line per conflict plus the header; the trailing newline ends the last line.
    expect(lines(csv).slice(0, -1)).toEqual([
      CONFLICT_CSV_HEADER,
      // Sorted by folder, so the file reads in the order the review is scanned.
      '/Archive/c.txt,needs an answer,/Archive',
      '/Photos/a.jpg,skip,/Photos',
      '/Photos/b.jpg,replace,/Photos'
    ])
  })

  it('keeps a path whole when it holds a comma, a quote or a newline', () => {
    const csv = conflictCsv(['/Notes/a, b "c".txt'], none)
    expect(csv.split('\n')[1]).toBe(
      '"/Notes/a, b ""c"".txt",needs an answer,/Notes'
    )
  })

  it('writes the header alone when nothing conflicts', () => {
    expect(conflictCsv([], none)).toBe(
      `${CONFLICT_CSV_BOM}${CONFLICT_CSV_HEADER}\n`
    )
  })
})

it('marks a replacement the destination no longer holds as needing an answer', () => {
  // The import refuses to replace a file it cannot see, so a row claiming "replace"
  // would record a write nobody is going to make.
  const csv = conflictCsv(['/Gone/a.jpg'], {
    ...none,
    replaced: ['/Gone/a.jpg'],
    stale: ['/Gone/a.jpg']
  })
  expect(lines(csv)[1]).toBe('/Gone/a.jpg,needs an answer,/Gone')
})

it('starts with a byte-order mark, so a spreadsheet reads the paths as UTF-8', () => {
  // Excel decodes a bare CSV with the system codepage, which turns an accented path
  // into something nobody can compare with the list on screen.
  const csv = conflictCsv(['/Photos/a.jpg'], none)
  expect(csv.startsWith(CONFLICT_CSV_BOM)).toBe(true)
  expect(lines(csv)[1]).toBe('/Photos/a.jpg,needs an answer,/Photos')
})
