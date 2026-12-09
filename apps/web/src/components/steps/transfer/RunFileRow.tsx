import { ItemState, type SendingProgress, OUTCOME } from '@sozos/contracts'
import type {
  FileTransferItem,
  ItemTimings,
  TransferProgress
} from '@sozos/contracts'
import { Progress } from '@/components/ui/progress'
import { PartsField } from './PartsField'
import { seedOf } from './parts-field'
import { PREVIEW_SIZES } from '@/lib/thumbnail-jobs'
import type { PreviewStates } from '@/lib/thumbnail-jobs'
import { cn, formatBytes } from '@/lib/utils'
import type { SendingBlocks } from './use-sending-blocks'
import { formatDuration } from './use-sending-blocks'
import { outcomeOf, readProgress } from './run-figures'
import {
  FILE_ROW_COPY,
  blockCaption,
  fileLabel,
  previewLine,
  readCaption
} from './run-file-copy'

/**
 * One file, and where the copy has got to on it.
 *
 * The label is the answer, in the fewest words that stay true: a confirmed copy
 * says so once, an overwrite says what happened to the copy it replaced only
 * when the destination actually removed it, and a file whose result nobody knows
 * says that. A file being read shows its own bar; inside a
 * group the block owns the send bar, so a member only draws while its own read
 * is the thing happening.
 */
export function RunFileRow({
  item,
  inBin = false,
  isExecuting,
  pausing,
  blockOf,
  progress,
  previewStates,
  sending
}: {
  item: FileTransferItem
  inBin?: boolean
  isExecuting: boolean
  pausing: boolean
  blockOf: Map<string, SendingProgress>
  progress: TransferProgress | null
  previewStates: PreviewStates
  sending: SendingBlocks
}) {
  const file = item.selection.file
  const outcome = outcomeOf(item, isExecuting)
  const live = !outcome && item.state === ItemState.InProgress
  const showBar = live && !pausing && !(inBin && blockOf.has(item.id))
  const label = fileLabel(item, outcome, pausing)
  const previews = previewStates?.[item.id]
  // A row inside a group sits tighter than the same row on its own: the group
  // box already draws the lines the row would otherwise carry.
  // `small` is 0.8em of whatever it inherits, which made the row's own lines
  // (the read count, the parts count, the step timings) 9.6px at a 12px row.
  // The row states the size once for every one of them.
  const row = `flex items-start border-t border-line-soft text-xs leading-normal [&_b]:mb-0.75 [&_b]:block [&_b]:text-body [&_small]:block [&_small]:text-xs [&_small]:text-ink-faint ${inBin ? 'gap-2.5 px-0 py-2.75 [&:first-child]:pt-2.5' : 'gap-3.5 py-4 pr-2 pl-0'}`
  return (
    <div className={row} data-slot="run-file">
      <i
        className={cn(
          'mt-1 size-2.5 flex-none rounded-full',
          DOT_TONE[outcome ?? 'waiting']
        )}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <b className={inBin ? 'leading-stack' : undefined}>{file.path}</b>
        {!showBar && <small>{label}</small>}
        {showBar && (
          <FileBar
            item={item}
            blockOf={blockOf}
            progress={progress}
            sending={sending}
          />
        )}
        {outcome === OUTCOME.unknown && (
          <small className="block text-warn-ink-soft">
            {FILE_ROW_COPY.unknownCheck}
          </small>
        )}
        {item.error && <small>{item.error}</small>}
        <Steps timings={progress?.timings?.[item.id]} />
        {inBin && (
          <small className="tabular-nums">{formatBytes(file.size)}</small>
        )}
        {previews && <small>{previewLine(previews, PREVIEW_SIZES)}</small>}
      </div>
      {!inBin && (
        <span className="text-xs leading-body text-ink-faint">
          {formatBytes(file.size)}
        </span>
      )}
    </div>
  )
}

/** One dot per outcome: confirmed, nobody knows, or not this file's turn. */
const DOT_TONE = {
  committed: 'bg-accent',
  unknown: 'bg-warn-line',
  'known-not-committed': 'bg-line-strong',
  waiting: 'bg-line-strong'
} as const

/**
 * The bar a copying file shows, and what it is measuring.
 *
 * Reading can finish before the copy does. Once the destination starts sending this
 * file's block, the bar changes job and measures that. A file larger than one slab
 * uploads while it is still being read, so the block's parts keep telling the
 * truth underneath a read count that has stopped climbing.
 */
function FileBar({
  item,
  blockOf,
  progress,
  sending
}: {
  item: FileTransferItem
  blockOf: Map<string, SendingProgress>
  progress: TransferProgress | null
  sending: SendingBlocks
}) {
  const file = item.selection.file
  const read = readProgress(progress?.reading?.[item.id], file.size)
  const block = read.complete ? blockOf.get(item.id) : undefined
  const alsoSending = block ? undefined : blockOf.get(item.id)
  const caption = block
    ? blockCaption(sending.noteFor(block), block.totalParts)
    : readCaption(read, alsoSending)
  return (
    <div className="mt-2.25 max-w-90">
      {/* The same region, twice: the drive's read is a bar, and the block's
          write is the block itself. One subject at a time. The tile is taller
          than the bar, so the row grows once when the write starts. A file that
          fills a bin by itself is drawn in a group, and this region belongs to
          the items that have no group to draw them. */}
      {block ? (
        <PartsField
          parts={block.parts}
          totalParts={block.totalParts}
          seed={seedOf(file.path)}
          label={`Sending ${file.path} to Sia`}
        />
      ) : (
        <div className="flex h-6 items-center">
          <Progress
            aria-label={`Reading ${file.path} from your drive`}
            value={read.percent}
          />
        </div>
      )}
      <small className="mt-1.25 block text-xs tabular-nums">{caption}</small>
    </div>
  )
}

/** Per file, where the file is: a missing step was not measured. */
function Steps({ timings }: { timings: ItemTimings | undefined }) {
  if (!timings) return null
  const steps: [string, number | undefined][] = [
    ['read', timings.readMs],
    ['send', timings.addMs],
    ['seal', timings.sealMs],
    ['pin', timings.pinMs],
    ['total', timings.totalMs]
  ]
  const shown = steps.filter(
    (step): step is [string, number] => step[1] !== undefined
  )
  if (!shown.length) return null
  return (
    <small className="text-xs tabular-nums tracking-normal">
      {shown.map(([name, ms]) => `${name} ${formatDuration(ms)}`).join(' · ')}
    </small>
  )
}
