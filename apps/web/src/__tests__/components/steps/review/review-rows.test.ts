import { expect, it } from 'vitest'
import {
  ItemState,
  SelectionKind,
  type ByteTransferPlan,
  type FileResource,
  OUTCOME,
  NOT_COMMITTED
} from '@sozos/contracts'
import {
  Attention,
  attentionOf,
  ATTENTION_ORDER,
  rank,
  reviewRows,
  ROWS_PER_PAGE,
  rowState
} from '@/components/steps/review/review-rows'

/**
 * The review list's order and pages, mounted nowhere.
 *
 * The list exists so a person can find the one path they did not mean to pick.
 * These cases pin the two halves of that: what a row needs from them, and where
 * that need puts it.
 */

type PlanItem = ByteTransferPlan['items'][number]

const file = (path: string, id = path): FileResource => ({
  id,
  name: path.slice(path.lastIndexOf('/') + 1),
  path,
  size: 1024 as FileResource['size'],
  modifiedTime: 1,
  mimeType: 'text/plain',
  parentId: 'root'
})

const item = (
  path: string,
  state: ItemState,
  outcome?: PlanItem['outcome']
): PlanItem =>
  ({
    state,
    retryCount: 0,
    selection: { kind: SelectionKind.File, file: file(path) },
    ...(outcome ? { outcome } : {})
  }) as PlanItem

const planOf = (items: PlanItem[]): ByteTransferPlan =>
  ({ items }) as ByteTransferPlan

it('orders attention pending, unknown, skipped, done', () => {
  expect(ATTENTION_ORDER).toEqual([
    Attention.Pending,
    Attention.Unknown,
    Attention.Skipped,
    Attention.Done
  ])
  const pending = item('/a.txt', ItemState.Pending)
  const unknown = item('/b.txt', ItemState.Failed, { kind: OUTCOME.unknown })
  const skipped = item('/c.txt', ItemState.Skipped, {
    kind: OUTCOME.knownNotCommitted,
    reason: NOT_COMMITTED.collisionSkipped
  })
  const done = item('/d.txt', ItemState.Completed, { kind: OUTCOME.committed })
  expect([done, skipped, unknown, pending].map(rank)).toEqual([3, 2, 1, 0])
})

it('reads a file the plan does not mention as pending review', () => {
  expect(attentionOf(undefined)).toBe(Attention.Pending)
  expect(rowState(item('/a.txt', ItemState.Pending))).toBe('Pending review')
})

it('names each state in the words the screen uses', () => {
  const cases: [PlanItem, string][] = [
    [item('/a.txt', ItemState.Pending), 'Pending review'],
    [
      item('/b.txt', ItemState.Failed, { kind: OUTCOME.unknown }),
      'A copy needs checking'
    ],
    [
      item('/c.txt', ItemState.Skipped, {
        kind: OUTCOME.knownNotCommitted,
        reason: NOT_COMMITTED.collisionSkipped
      }),
      'Skipped (no write)'
    ],
    [
      item('/d.txt', ItemState.Completed, { kind: OUTCOME.committed }),
      'Completed'
    ]
  ]
  expect(cases.map(([member]) => rowState(member))).toEqual(
    cases.map(([, words]) => words)
  )
})

it('does not call a write nobody can retry completed', () => {
  // The engine records a failed file the destination refused as known not to have
  // landed and not retryable. Its state is failed, so the row is not done, and the
  // totals count it as one that needs checking.
  const refused = item('/a.txt', ItemState.Failed, {
    kind: OUTCOME.knownNotCommitted,
    reason: NOT_COMMITTED.freshReviewRequired
  })
  expect(attentionOf(refused)).toBe(Attention.Unknown)
  expect(rowState(refused)).toBe('A copy needs checking')
})

it('puts what needs an answer first, whatever order it was handed', () => {
  const page = reviewRows(
    [file('/done.txt'), file('/todo.txt')],
    planOf([
      item('/done.txt', ItemState.Completed, { kind: OUTCOME.committed }),
      item('/todo.txt', ItemState.Pending)
    ]),
    0
  )
  expect(
    page.groups.flatMap((group) => group.rows.map((row) => row.name))
  ).toEqual(['todo.txt', 'done.txt'])
})

it('groups a page by the folder it lands in, and names the name inside it', () => {
  const page = reviewRows(
    [file('/photos/a.png'), file('/photos/b.png'), file('/notes.txt')],
    null,
    0
  )
  expect(page.groups.map((group) => group.directory)).toEqual(['/photos', '/'])
  expect(page.groups.map((group) => group.rows.map((row) => row.name))).toEqual(
    [['a.png', 'b.png'], ['notes.txt']]
  )
  expect(page.groups.flatMap((g) => g.rows).every((row) => !row.state)).toBe(
    true
  )
})

it('clamps a stale page number to the last page', () => {
  const files = Array.from({ length: ROWS_PER_PAGE + 1 }, (_, index) =>
    file(`/batch/${index}.bin`)
  )
  const last = reviewRows(files, null, 9)
  expect(last.page).toBe(1)
  expect(last.pageCount).toBe(2)
  expect(last.shown).toBe(1)
  expect(last.total).toBe(ROWS_PER_PAGE + 1)
})
