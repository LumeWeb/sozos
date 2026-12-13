import { useState } from 'react'
import { ItemState, OUTCOME, SelectionKind } from '@sozos/contracts'
import type {
  FileTransferItem,
  TransferItem,
  TransferProgress
} from '@sozos/contracts'
import { Button } from '@/components/ui/button'
import { FOCUS_RING_CLASS } from '@/components/ui/focus-ring'
import { binLayout, type Bin } from '@/lib/bins'
import { ROWS_PER_PAGE } from '@/lib/page-size'
import { many } from '@/lib/many'
import type { PreviewStates } from '@/lib/thumbnail-jobs'
import { RunFileRow } from './RunFileRow'
import { RunGroup } from './RunGroup'
import { blocksOf, useSendingBlocks } from './use-sending-blocks'

/**
 * The files, in the three containers their answers deserve.
 *
 * What is moving, what cannot be answered, and what is already settled are three
 * different questions, so they are three lists: interleaving them in plan order
 * made a finished group sit between two moving ones, which reads as "still going"
 * no matter how green it looks. What is still waiting folds away at the bottom,
 * because nothing is happening in it yet. Every planned row exists from the
 * first render to the last, so a row never appears or disappears mid-run.
 *
 * A failed commit is one event, so its files are left out of these lists and
 * named once, as the block they were, by the notices above.
 */
type Row = ReturnType<typeof binLayout>[number]
/** The three lists a run's rows are grouped into, and the one they wait in. */
enum Section {
  Copying = 'copying',
  Attention = 'attention',
  Done = 'done',
  Waiting = 'waiting'
}

const heading: Record<Section, string> = {
  [Section.Copying]: 'Copying now',
  [Section.Attention]: 'Needs attention',
  [Section.Done]: 'Copied',
  [Section.Waiting]: 'Waiting'
}

const headingTone: Record<Section, string> = {
  [Section.Copying]: 'text-accent-ink',
  [Section.Attention]: 'text-warn-ink-soft',
  [Section.Done]: 'text-ink-muted',
  [Section.Waiting]: 'text-ink-muted'
}

export function RunFileList({
  items,
  isExecuting,
  pausing,
  progress,
  previewStates,
  slabBytes,
  groupedReplacements
}: {
  items: readonly TransferItem[]
  isExecuting: boolean
  pausing: boolean
  progress: TransferProgress | null
  previewStates: PreviewStates
  /** Buffered bytes one slab occupies: a group's blocks are bytes over this. */
  slabBytes: number
  /** Whether this destination commits a reviewed replacement with its own upload. */
  groupedReplacements: boolean
}) {
  const importItems = items.filter((item) => item.state !== ItemState.Skipped)
  const blocked = new Set(progress?.blockFailure?.itemIds ?? [])
  // The plan's bins, in plan order: fixed before the run, so a row never moves.
  const layout = binLayout(
    importItems.filter((item) => !blocked.has(item.id)),
    groupedReplacements
  )
  const groups = layout.flatMap((row) => ('bin' in row ? [row.bin] : []))
  // "Group 3 of 6" is an address: it says where this box sits in the run, which is
  // what a person is looking for when one box is slow.
  const groupLabel = (bin: Bin) =>
    groups.length > 1
      ? `Group ${groups.findIndex((group) => group.key === bin.key) + 1} of ${groups.length}`
      : 'Group'
  const { blocks, blockOf } = blocksOf(progress, items)
  const sending = useSendingBlocks(blocks, isExecuting)

  const members = (row: Row) => ('bin' in row ? row.bin.members : [row.single])
  const sectionOf = (row: Row): Section => {
    const list = members(row)
    if (list.some((member) => member.state === ItemState.InProgress))
      return Section.Copying
    if (
      list.some(
        (member) => member.outcome?.kind === OUTCOME.unknown || member.error
      )
    )
      return Section.Attention
    if (
      list.every(
        (member) => member.state === ItemState.Pending && !member.outcome
      )
    )
      return Section.Waiting
    return Section.Done
  }
  const grouped: Record<Section, Row[]> = {
    [Section.Copying]: [],
    [Section.Attention]: [],
    [Section.Done]: [],
    [Section.Waiting]: []
  }
  for (const row of layout) grouped[sectionOf(row)].push(row)
  const filesIn = (rows: Row[]) =>
    rows.reduce(
      (sum, row) => sum + ('bin' in row ? row.bin.members.length : 1),
      0
    )
  const countLabel = (rows: Row[]) => {
    const bins = rows.filter((row) => 'bin' in row).length
    return bins
      ? `${many(bins, 'group')} · ${many(filesIn(rows), 'file')}`
      : many(rows.length - bins, 'file')
  }
  const render = (row: Row, folded: boolean) => {
    if ('bin' in row)
      return (
        <RunGroup
          key={row.bin.key}
          bin={row.bin}
          folded={folded}
          groupLabel={groupLabel(row.bin)}
          isExecuting={isExecuting}
          pausing={pausing}
          blockOf={blockOf}
          progress={progress}
          previewStates={previewStates}
          sending={sending}
          slabBytes={slabBytes}
        />
      )
    if (row.single.selection.kind === SelectionKind.File)
      return (
        <RunFileRow
          key={row.single.id}
          item={row.single as FileTransferItem}
          isExecuting={isExecuting}
          pausing={pausing}
          blockOf={blockOf}
          progress={progress}
          previewStates={previewStates}
          sending={sending}
        />
      )
    return null
  }
  /**
   * How many rows of a list are drawn, per section.
   *
   * A run of tens of thousands draws one row per file, and the browser pays for
   * every one of them whether or not anybody scrolls that far. Each list draws a
   * page and offers the rest, so the cost of a settled file is a count.
   */
  const [revealed, setRevealed] = useState<Partial<Record<Section, number>>>({})
  const pageOf = (section: Section) => revealed[section] ?? ROWS_PER_PAGE
  const more = (section: Section, held: number) =>
    setRevealed((current) => ({
      ...current,
      [section]: pageOf(section) + held
    }))
  const drawRows = (section: Section, rows: Row[], folded: boolean) => {
    const page = rows.slice(0, pageOf(section))
    return (
      <>
        {page.map((row) => render(row, folded))}
        {rows.length > page.length && (
          // The words are the section's, because two lists can overflow by the same
          // amount and two presses reading the same are two a reader cannot tell apart.
          <Button
            variant="plain"
            size="sm"
            aria-label={`Show ${Math.min(ROWS_PER_PAGE, rows.length - page.length)} more ${heading[section].toLowerCase()}`}
            onClick={() => more(section, ROWS_PER_PAGE)}
          >
            Show {Math.min(ROWS_PER_PAGE, rows.length - page.length)} more
          </Button>
        )}
      </>
    )
  }
  const sections: Section[] = [Section.Copying, Section.Attention, Section.Done]

  return (
    <section aria-label="Files in this import">
      <h3 className="mt-6.5 mb-2.25 font-sans text-title font-bold tracking-title">
        Files ({importItems.length})
      </h3>
      <div className="max-h-[min(55vh,38.75rem)] overflow-y-auto [&>div+section]:mt-3.5">
        {sections.map(
          (section) =>
            grouped[section].length > 0 && (
              <section
                className="pt-1.5 [&:not(:first-child)]:mt-5"
                key={section}
                aria-label={heading[section]}
              >
                <h4
                  className={`mb-2 flex items-baseline justify-between gap-2.5 text-xs font-bold tracking-wide uppercase ${headingTone[section]}`}
                >
                  {heading[section]}
                  <span className="text-xs font-mild tracking-normal text-ink-faint normal-case">
                    {countLabel(grouped[section])}
                  </span>
                </h4>
                {drawRows(section, grouped[section], false)}
              </section>
            )
        )}
        {grouped[Section.Waiting].length > 0 && (
          <details
            data-slot="waiting-groups"
            className={
              'mt-5 border-t border-line-soft [&>summary]:cursor-pointer [&>summary]:py-3.25 [&>summary]:text-body [&>summary]:font-semibold [&>summary]:text-accent-ink'
            }
          >
            <summary className={FOCUS_RING_CLASS}>
              {countLabel(grouped[Section.Waiting])} waiting
            </summary>
            <div className="pb-1">
              {drawRows(Section.Waiting, grouped[Section.Waiting], true)}
            </div>
          </details>
        )}
      </div>
    </section>
  )
}
