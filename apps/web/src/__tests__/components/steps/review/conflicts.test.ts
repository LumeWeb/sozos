import { describe, expect, it } from 'vitest'
import { Decision } from '@sozos/contracts'
import {
  conflictGroups,
  DirectoryAnswer,
  type ConflictRead
} from '@/components/steps/review/conflicts'

const none: ConflictRead = { skipped: [], replaced: [], versioned: [] }

describe('grouping conflicts by the folder they land in', () => {
  it('folds a thousand paths into the folders a person recognises', () => {
    const paths = Array.from(
      { length: 1_204 },
      (_, index) => `/Photos/2023/f${index}.jpg`
    )
    const groups = conflictGroups(paths, none)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.directory).toBe('/Photos/2023')
    expect(groups[0]!.paths).toHaveLength(1_204)
    expect(groups[0]!.unresolved).toBe(1_204)
    expect(groups[0]!.answer).toBe(DirectoryAnswer.None)
  })

  it('puts the folders that still need an answer first', () => {
    const groups = conflictGroups(
      ['/Settled/a.txt', '/Waiting/b.txt', '/Settled/c.txt'],
      { ...none, skipped: ['/Settled/a.txt', '/Settled/c.txt'] }
    )
    expect(groups.map((group) => group.directory)).toEqual([
      '/Waiting',
      '/Settled'
    ])
  })

  it('reads a folder that holds one answer as holding it', () => {
    const groups = conflictGroups(['/Done/a.txt', '/Done/b.txt'], {
      ...none,
      replaced: ['/Done/a.txt', '/Done/b.txt']
    })
    expect(groups[0]!.answer).toBe(Decision.Replace)
    expect(groups[0]!.unresolved).toBe(0)
  })

  it('reads a folder holding two answers as holding neither', () => {
    const groups = conflictGroups(['/Mixed/a.txt', '/Mixed/b.txt'], {
      skipped: [],
      replaced: ['/Mixed/a.txt'],
      versioned: ['/Mixed/b.txt']
    })
    expect(groups[0]!.answer).toBe(DirectoryAnswer.None)
  })

  it('hands back the paths a folder still needs an answer for', () => {
    const groups = conflictGroups(['/Mix/a', '/Mix/b', '/Mix/c'], {
      skipped: ['/Mix/a'],
      replaced: [],
      versioned: []
    })
    // The folder's own answer is written from this list, so it is the same fact the
    // row prints rather than a rescan of every answer list.
    expect(groups[0]!.unanswered).toEqual(['/Mix/b', '/Mix/c'])
  })

  it('counts every answer a folder holds, not just the first', () => {
    const groups = conflictGroups(['/Mix/a', '/Mix/b', '/Mix/c', '/Mix/d'], {
      skipped: ['/Mix/a'],
      replaced: ['/Mix/b'],
      versioned: ['/Mix/c']
    })
    expect(groups[0]).toMatchObject({
      skipped: 1,
      replaced: 1,
      versioned: 1,
      unresolved: 1
    })
  })
})
