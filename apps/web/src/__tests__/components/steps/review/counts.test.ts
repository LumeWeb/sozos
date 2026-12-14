import { describe, expect, it } from 'vitest'
import {
  ItemState,
  SelectionKind,
  type FileTransferItem
} from '@sozos/contracts'
import {
  countSentence,
  counted,
  importCounts,
  type ImportCounts
} from '@/components/steps/review/counts'
import { reviewFacts, type ReviewFacts } from '@/components/steps/review/facts'
import { startBlocked, startLabel } from '@/components/steps/review/mode'
import { ReviewMode } from '@/components/steps/review/mode'

function item(path: string, state = ItemState.Pending): FileTransferItem {
  return {
    id: path,
    state,
    retryCount: 0,
    selection: {
      kind: SelectionKind.File,
      file: {
        id: path,
        name: path.slice(1),
        path,
        size: 1 as FileTransferItem['selection']['file']['size'],
        modifiedTime: 1,
        mimeType: 'text/plain',
        parentId: 'root'
      }
    }
  }
}

function facts(items: FileTransferItem[]): ReviewFacts {
  const pending = items.filter((entry) => entry.state === ItemState.Pending)
  return {
    runnable: pending,
    unobstructed: pending.length,
    collided: 0,
    completed: items.filter((entry) => entry.state === ItemState.Completed)
      .length,
    skipped: 0,
    unreadable: 0,
    unreadablePaths: [],
    blocked: items.filter(
      (entry) =>
        entry.state !== ItemState.Pending && entry.state !== ItemState.Completed
    ).length,
    settled: false
  }
}

describe('what the review is about to do, in numbers that add up', () => {
  it('accounts for every selected file, once', () => {
    // The plan holds two runnable files, one already skipped because the destination
    // held it, and one already there.
    const plan = [item('/b'), item('/c')]
    const counts = importCounts(
      { ...facts(plan), skipped: 1, completed: 1 },
      {
        skipped: [],
        replaced: ['/b'],
        versioned: ['/c'],
        unresolved: []
      }
    )
    expect(counts).toMatchObject({
      copy: 0,
      replace: 1,
      version: 1,
      skip: 1,
      failed: 0
    })
    expect(
      counts.copy +
        counts.replace +
        counts.version +
        counts.skip +
        counts.unanswered +
        counts.failed +
        counts.completed
      // The two runnable files, the skipped one and the completed one.
    ).toBe(plan.length + 2)
  })

  it('counts an undecided conflict as an answer nobody has given', () => {
    const counts = importCounts(facts([item('/a'), item('/b')]), {
      skipped: [],
      replaced: [],
      versioned: [],
      unresolved: ['/b']
    })
    expect(counts.unanswered).toBe(1)
    expect(counts.copy).toBe(1)
  })

  it('names the files nothing will copy as failed, not as copied', () => {
    const counts = importCounts(facts([item('/gone', ItemState.Failed)]), {
      skipped: [],
      replaced: [],
      versioned: [],
      unresolved: []
    })
    expect(counts.failed).toBe(1)
    expect(counts.copy).toBe(0)
  })
})

describe('the counts as a sentence, and the press that reads them', () => {
  const counts = (overrides: Partial<ImportCounts> = {}): ImportCounts => ({
    copy: 0,
    replace: 0,
    version: 0,
    skip: 0,
    unreadable: 0,
    unanswered: 0,
    failed: 0,
    completed: 0,
    ...overrides
  })

  it('names what the import does first, and hides what it is not doing', () => {
    expect(countSentence(counts({ copy: 4_812, replace: 188 }))).toBe(
      '4,812 to copy · 188 to replace'
    )
    expect(countSentence(counts({ copy: 4_812 }))).toBe('4,812 to copy')
  })

  it('says which files the source would not open', () => {
    expect(countSentence(counts({ copy: 3, unreadable: 2 }))).toBe(
      '3 to copy · 2 couldn’t be read'
    )
  })

  it('counts every file of a selection once, including one it cannot read', () => {
    expect(counted(counts({ copy: 3, unreadable: 2 }))).toBe(5)
  })

  it('says how many files a press writes, counting every one it writes', () => {
    expect(
      startLabel('Start import', { copy: 4, replace: 0, version: 0 })
    ).toBe('Start import · 4 files')
    expect(
      startLabel('Start import', { copy: 4_812, replace: 188, version: 0 })
    ).toBe('Start import · 5,000 files, 188 replaced')
    expect(
      startLabel('Start import', { copy: 4, replace: 0, version: 6 })
    ).toBe('Start import · 10 files')
    expect(
      startLabel('Continue previews', { copy: 0, replace: 0, version: 0 })
    ).toBe('Continue previews')
  })

  it('refuses the press while a conflict has no answer', () => {
    const base = { ready: true, running: false, pending: 5 }
    expect(startBlocked(ReviewMode.Fresh, base)).toBe(false)
    expect(startBlocked(ReviewMode.Fresh, { ...base, unanswered: 2 })).toBe(
      true
    )
  })
})

it('counts a file skipped because the destination holds it, from the plan', () => {
  // A skip is written into the plan as a skipped item, so it is not runnable and a
  // count read only from the runnable items reports zero skipped files while the
  // plan holds thousands.
  const skippedFile = {
    ...item('/a'),
    state: ItemState.Skipped,
    outcome: { kind: 'known-not-committed', reason: 'collision-skipped' },
    selection: {
      kind: SelectionKind.File as const,
      file: item('/a').selection.file,
      conflict: {
        path: '/a',
        action: 'skip' as const,
        observedId: 'a'
      }
    }
  }
  const plan = {
    id: 'review',
    items: [skippedFile, item('/b')],
    totalSize: 0,
    itemCount: 2,
    createdAt: 1,
    updatedAt: 1,
    mechanism: 'bytes',
    placement: 'preserve-path',
    source: {},
    destination: {}
  } as never
  const read = reviewFacts(plan, [
    { id: 'a', path: '/a', size: 1, isCurrent: true }
  ] as never)
  const decided = importCounts(read, {
    skipped: ['/a'],
    replaced: [],
    versioned: [],
    unresolved: []
  })
  expect(decided.skip).toBe(1)
  expect(decided.copy).toBe(1)
})
