import {
  ItemState,
  SelectionKind,
  type ByteTransferPlan,
  type FileResource
} from '@sozos/contracts'
import { isRunnableItem } from '@sozos/transfer'
import { describeReviewedType, type ReviewedTypeCopy } from './file-type-copy'

/**
 * The review list's order, pages and rows, decided away from the markup.
 *
 * Someone checking an import is looking for the one path they did not mean to
 * pick, so the list is grouped by the folder each file lands in and ordered by how
 * much attention a row needs. Both of those are the same question (what
 * does this row need from me), so the words a row prints and the place it sorts
 * to come from one reading, `attentionOf`.
 */

/** A page is what fits a dialog without hiding the footer. */
export const ROWS_PER_PAGE = 20

/**
 * What a row needs from the person reviewing it, in the order it needs it.
 *
 * Pending first, then uncertain, then skipped by choice, then done. A rerun puts
 * what it could not vouch for at the top, where the next answer belongs.
 */
export enum Attention {
  Pending = 'pending',
  Unknown = 'unknown',
  Skipped = 'skipped',
  Done = 'done'
}

export const ATTENTION_ORDER: readonly Attention[] = [
  Attention.Pending,
  Attention.Unknown,
  Attention.Skipped,
  Attention.Done
]

/** One file, as one line of the list. */
export interface ReviewRow {
  file: FileResource
  /** The name inside its directory, which is what the row prints. */
  name: string
  /** What the row says about the file's state, absent before a plan exists. */
  state?: string
  /** What review learned about the type, when the plan reached a file. */
  described: ReviewedTypeCopy | null
}

export interface ReviewGroup {
  /** The folder the files land in. */
  directory: string
  rows: ReviewRow[]
}

export interface ReviewPage {
  groups: ReviewGroup[]
  /** The page drawn, after a stale page number clamps to the last one. */
  page: number
  pageCount: number
  /** Files on this page. */
  shown: number
  /** Files the review holds, across every page. */
  total: number
}

type PlanItem = ByteTransferPlan['items'][number]

export function attentionOf(item: PlanItem | undefined): Attention {
  // A file the plan does not mention is waiting for review like any other.
  if (!item || isRunnableItem(item)) return Attention.Pending
  if (item.state === ItemState.Completed) return Attention.Done
  if (item.state === ItemState.Skipped) return Attention.Skipped
  // A write nobody can retry and a file a run died on both need a person, whether
  // or not the destination said the write did not land. A row says that instead of
  // calling the file completed.
  return Attention.Unknown
}

/** A row's rank is its place in `ATTENTION_ORDER`. */
export function rank(item: PlanItem | undefined): number {
  return ATTENTION_ORDER.indexOf(attentionOf(item))
}

/**
 * One row's state, in the words the rest of the screen uses.
 *
 * "Needs checking" is an item nobody can vouch for, and a rerun leaves it alone
 * unless it is asked.
 */
export function rowState(item: PlanItem): string {
  switch (attentionOf(item)) {
    case Attention.Pending:
      return 'Pending review'
    case Attention.Unknown:
      return 'A copy needs checking'
    case Attention.Skipped:
      return 'Skipped (no write)'
    case Attention.Done:
      return 'Completed'
  }
}

function directoryOf(file: FileResource): string {
  return file.path.slice(0, file.path.lastIndexOf('/')) || '/'
}

function rowFor(
  file: FileResource,
  item: PlanItem | undefined,
  directory: string
): ReviewRow {
  const output =
    item?.selection.kind === SelectionKind.File
      ? item.selection.output
      : undefined
  return {
    file,
    name: file.path.slice(directory === '/' ? 1 : directory.length + 1),
    ...(item ? { state: rowState(item) } : {}),
    described: output ? describeReviewedType(output, file) : null
  }
}

/**
 * The page of groups the dialog draws.
 *
 * Grouping happens after paging, so a page holds the files it holds and a folder
 * that spans two pages appears on both.
 */
export function reviewRows(
  files: readonly FileResource[],
  plan: ByteTransferPlan | null,
  page: number
): ReviewPage {
  const itemByFileId = new Map(
    plan?.items.map((item) => [item.selection.file.id, item]) ?? []
  )
  const ordered = plan
    ? [...files].sort(
        (left, right) =>
          rank(itemByFileId.get(left.id)) - rank(itemByFileId.get(right.id))
      )
    : [...files]
  const pageCount = Math.max(1, Math.ceil(ordered.length / ROWS_PER_PAGE))
  const shownPage = Math.min(Math.max(page, 0), pageCount - 1)
  const visible = ordered.slice(
    shownPage * ROWS_PER_PAGE,
    (shownPage + 1) * ROWS_PER_PAGE
  )
  const byDirectory = new Map<string, ReviewRow[]>()
  for (const file of visible) {
    const directory = directoryOf(file)
    const rows = byDirectory.get(directory) ?? []
    rows.push(rowFor(file, itemByFileId.get(file.id), directory))
    byDirectory.set(directory, rows)
  }
  return {
    groups: [...byDirectory].map(([directory, rows]) => ({ directory, rows })),
    page: shownPage,
    pageCount,
    shown: visible.length,
    total: files.length
  }
}
