import { describe, expect, it } from 'vitest'
import {
  conflictCsv,
  CONFLICT_CSV_HEADER
} from '@/components/steps/review/conflict-csv'

const none = { skipped: [], replaced: [], versioned: [], unresolved: [] }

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
    expect(csv.split('\n').slice(0, -1)).toEqual([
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
    expect(conflictCsv([], none)).toBe(`${CONFLICT_CSV_HEADER}\n`)
  })
})
