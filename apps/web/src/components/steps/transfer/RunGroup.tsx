import { useState } from 'react'
import type { SendingProgress, TransferProgress } from '@sozos/contracts'
import { Button } from '@/components/ui/button'
import { ROWS_PER_PAGE } from '@/lib/page-size'
import { BlockField } from './BlockField'
import { PartsField } from './PartsField'
import { Explanation } from './Measure'
import { cellScaleNote, seedOf } from './parts-field'
import type { Bin } from '@/lib/bins'
import type { PreviewStates } from '@/lib/thumbnail-jobs'
import { many } from '@/lib/many'
import { cn, formatBytes } from '@/lib/utils'
import { RunFileRow } from './RunFileRow'
import type { SendingBlocks } from './use-sending-blocks'
import {
  GROUP_NAME_WEIGHT,
  GROUP_TONE,
  groupState,
  groupStateLabel,
  GroupState
} from './run-figures'

/**
 * One group: a box that says how many files it holds and what it is doing.
 *
 * A group's rows sit inside a border with their own spacing, so a file that keeps
 * its own commit cannot look like the last row of the group above it, and a group
 * waiting its turn takes one line.
 *
 * Inside a sending group the block is the subject, at two grains: the group's
 * blocks as one cell each, which shows the size of the commit, and, while a block
 * is on its way, that block's parts as the tile below. No part of a block
 * belongs to any one file, so the members show their own read progress and
 * nothing else.
 */
export function RunGroup({
  bin,
  folded = false,
  groupLabel,
  isExecuting,
  pausing,
  blockOf,
  progress,
  previewStates,
  sending,
  slabBytes
}: {
  bin: Bin
  folded?: boolean
  /** "Group 3 of 6" is an address in the run. */
  groupLabel: string
  isExecuting: boolean
  pausing: boolean
  blockOf: Map<string, SendingProgress>
  progress: TransferProgress | null
  previewStates: PreviewStates
  sending: SendingBlocks
  /** Buffered bytes one slab occupies: what a block costs. */
  slabBytes: number
}) {
  /**
   * How many of this group's files are drawn.
   *
   * One bin packs small files together, so a group row can hold thousands of them:
   * the group's head states how many it holds, and the rows behind it are mounted a
   * page at a time rather than one per file.
   */
  const [shown, setShown] = useState(ROWS_PER_PAGE)
  const members = bin.members
  const block = members.map((member) => blockOf.get(member.id)).find(Boolean)
  const readings = groupState(members, {
    isExecuting,
    sending: block !== undefined
  })
  const allConfirmed = readings.state === GroupState.Confirmed

  const head = (
    <>
      <span className={GROUP_NAME_WEIGHT[readings.state]}>
        {many(members.length, 'file')} · {formatBytes(bin.bytes)}
      </span>
      <span className="text-caption tracking-wide text-ink-faint uppercase">
        {groupLabel}
      </span>
      <span className={cn('ml-auto text-xs', GROUP_TONE[readings.state])}>
        {groupStateLabel(readings)}
      </span>
      {block && (
        <span className="ml-auto font-semibold text-foreground tabular-nums">
          {sending.percentFor(block)}%
        </span>
      )}
    </>
  )
  const row = (member: Bin['members'][number]) => (
    <RunFileRow
      key={member.id}
      item={member}
      inBin
      isExecuting={isExecuting}
      pausing={pausing}
      blockOf={blockOf}
      progress={progress}
      previewStates={previewStates}
      sending={sending}
    />
  )
  // In the queued section a group is one line: nothing is happening in it yet,
  // and the files can be seen by starting it or by opening the section header.
  if (folded)
    return (
      <div
        data-slot="run-group"
        className="mt-2 rounded-lg border border-dashed border-border bg-transparent px-3 py-2.5"
      >
        <div className="flex flex-wrap items-baseline gap-2.5 text-sm text-ink-muted">
          <span className="w-0" aria-hidden="true" />
          {head}
        </div>
      </div>
    )
  return (
    <section
      data-slot="run-group"
      className="mt-3.5 rounded-lg border border-border bg-panel-soft px-3.5 py-3"
    >
      <div className="flex flex-wrap items-baseline gap-2.5 text-sm text-ink-muted">
        <span className="w-0" aria-hidden="true" />
        {head}
      </div>
      <div className="mt-2.5">
        {/* The group is one bin, so this is that bin's blocks: padding included,
            known before the first byte moves, lit only when the destination has
            pinned them. */}
        <BlockField
          bins={[{ bytes: bin.bytes, committed: allConfirmed }]}
          slabBytes={slabBytes}
          {...(block?.blocksSent === undefined
            ? {}
            : { sent: block.blocksSent })}
          label={
            groupLabel === 'Group'
              ? 'Blocks in this group'
              : `Blocks in group ${groupLabel}`
          }
        />
      </div>
      {block && (
        <div className="mt-2.5 mb-0.5">
          {/* The group is the block, so this region is where the bar gives way
              to the block's own parts. The same height either way: the group's
              header and its member rows do not move when the write starts. */}
          <PartsField
            parts={block.parts}
            totalParts={block.totalParts}
            seed={seedOf(groupLabel)}
            label="Sending the block to Sia"
          />
          <small className="mt-1 flex items-center gap-1.5 text-xs tabular-nums">
            {[sending.detailFor(block), cellScaleNote(block.totalParts)]
              .filter(Boolean)
              .join(' · ')}
            <Explanation question="What the pieces of a block are">
              A block travels to Sia in 30 pieces, and this counts the ones Sia
              has taken. It is the same wait as the squares above, at one
              block's size: the squares count whole blocks, this counts the
              pieces of the block being sent now.
            </Explanation>
          </small>
        </div>
      )}
      <div className="mt-2.5 border-t border-border">
        {members.slice(0, shown).map(row)}
        {members.length > shown && (
          <Button
            variant="plain"
            size="sm"
            aria-label={`Show ${Math.min(ROWS_PER_PAGE, members.length - shown)} more files in ${groupLabel.toLowerCase()}`}
            onClick={() => setShown((held) => held + ROWS_PER_PAGE)}
          >
            Show {Math.min(ROWS_PER_PAGE, members.length - shown)} more
          </Button>
        )}
      </div>
    </section>
  )
}
