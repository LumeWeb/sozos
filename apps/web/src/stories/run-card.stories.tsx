import type { Meta, StoryObj } from '@storybook/react-vite'
import {
  ItemState,
  SelectionKind,
  type ByteSize,
  type FileResource,
  type TransferProgress
} from '@sozos/contracts'
import { RunCard } from '@/components/steps/transfer/RunCard'
import {
  countPreviews,
  countRun,
  runPhase
} from '@/components/steps/transfer/run-figures'
import { SIA_OPTIMAL_DATA_BYTES } from '@sozos/sia-storage'

/**
 * The run card at the two shapes that look least alike.
 *
 * One file is the case where every measure on the card is a measure of one
 * thing: one confirmed file, one bar, and one group holding the file and the
 * twenty-six blocks it costs. Four files is the case the card was drawn for:
 * two large files that each fill a bin, and two small ones that share a third.
 * Both are here because a layout that reads well with a group can still leave a
 * lone measure sitting under a button with nothing to explain it.
 *
 * The fixture names mean nothing. A story is committed and screenshotted, and a
 * plausible file name could be taken for real.
 */
const GIB = 1024 ** 3

const meta = {
  title: 'Import/Run card',
  component: RunCard,
  parameters: { frame: 'panel' }
} satisfies Meta<typeof RunCard>

export default meta
type Story = StoryObj<typeof meta>

function file(name: string, size: number): FileResource {
  return {
    id: name,
    name,
    path: `/synthetic/${name}`,
    parentId: 'root',
    size: size as ByteSize,
    modifiedTime: 1,
    mimeType: 'application/octet-stream'
  }
}

function item(name: string, size: number, state: ItemState) {
  return {
    id: `item-${name}`,
    state,
    retryCount: 0,
    selection: { kind: SelectionKind.File as const, file: file(name, size) }
  }
}

type CardProps = React.ComponentProps<typeof RunCard>

function card(
  items: CardProps['items'],
  progress: TransferProgress
): CardProps {
  const importItems = items.filter((one) => one.state !== ItemState.Skipped)
  const counts = countRun(importItems, true)
  return {
    phase: runPhase({
      isExecuting: true,
      hasSnapshot: true,
      pauseRequested: false,
      counts,
      originalsComplete: counts.confirmed === importItems.length,
      previewIncomplete: false
    }),
    counts,
    importCount: importItems.length,
    skipped: items.length - importItems.length,
    percent: Math.round((counts.confirmed / importItems.length) * 100),
    bytesConfirmed: progress.bytesTransferred,
    bytesTotal: progress.totalBytes,
    rate: progress.transferRate,
    previews: countPreviews([]),
    slabBytes: SIA_OPTIMAL_DATA_BYTES,
    groupedReplacements: true,
    items,
    isExecuting: true,
    pausing: false,
    progress,
    previewStates: {},
    onPause: () => {},
    onContinue: () => {}
  }
}

const oneFile = [item('file-a.bin', GIB, ItemState.InProgress)]

export const OneFileOneGigabyte: Story = {
  args: card(oneFile, {
    completedCount: 0,
    failedCount: 0,
    skippedCount: 0,
    pendingCount: 1,
    totalBytes: GIB,
    bytesTransferred: 0,
    transferRate: 24_000_000,
    reading: { 'item-file-a.bin': 620_000_000 }
  })
}

const fourFiles = [
  item('file-a.bin', GIB, ItemState.Completed),
  item('file-b.bin', 700_000_000, ItemState.InProgress),
  item('file-c.txt', 4_000, ItemState.Pending),
  item('file-d.bin', 900_000, ItemState.Pending)
]

export const FourFilesInThreeGroups: Story = {
  args: card(fourFiles, {
    completedCount: 1,
    failedCount: 0,
    skippedCount: 0,
    pendingCount: 3,
    totalBytes: GIB + 701_000_000,
    bytesTransferred: GIB,
    transferRate: 24_000_000
  })
}

const twoBins = [
  item('file-a.bin', GIB, ItemState.InProgress),
  item('file-b.bin', GIB, ItemState.InProgress),
  item('file-c.bin', 900_000_000, ItemState.Pending),
  item('file-d.bin', 800_000_000, ItemState.Pending)
]

/**
 * Two bins on two rails.
 *
 * A device that affords two commits sends two blocks at once, and the card draws
 * one bar per block: each group carries its own parts and its own clock, and
 * neither borrows the other's numbers.
 */
export const TwoGroupsSending: Story = {
  args: card(twoBins, {
    completedCount: 0,
    failedCount: 0,
    skippedCount: 0,
    pendingCount: 4,
    totalBytes: 2 * GIB + 1_700_000_000,
    bytesTransferred: 0,
    transferRate: 24_000_000,
    sending: {
      parts: 12,
      totalParts: 750,
      bytes: 0,
      totalBytes: 4 * SIA_OPTIMAL_DATA_BYTES,
      elapsedMs: 42_000,
      itemIds: ['item-file-a.bin']
    },
    sendingBlocks: [
      {
        parts: 12,
        totalParts: 750,
        bytes: 0,
        totalBytes: 4 * SIA_OPTIMAL_DATA_BYTES,
        elapsedMs: 42_000,
        itemIds: ['item-file-a.bin']
      },
      {
        parts: 5,
        totalParts: 750,
        bytes: 0,
        totalBytes: 4 * SIA_OPTIMAL_DATA_BYTES,
        elapsedMs: 31_000,
        itemIds: ['item-file-b.bin']
      }
    ]
  })
}

const manySmall = Array.from({ length: 40 }, (_, index) =>
  item(`small-${index}.bin`, 4000, ItemState.InProgress)
)
const oneBig = [item('file-big.bin', GIB, ItemState.InProgress)]

/**
 * The two grains side by side, which is where they are easiest to mistake for each
 * other.
 *
 * A gigabyte is twenty-six blocks, so its group draws a long strip; forty small
 * files are one padded block, so that group draws a single square. Above both, the
 * strip counts whole blocks; below both, the tile counts the pieces of the block in
 * flight. Same wait, two sizes.
 */
export const BigFileBesideSmallFiles: Story = {
  args: card([...oneBig, ...manySmall], {
    completedCount: 0,
    failedCount: 0,
    skippedCount: 0,
    pendingCount: 41,
    totalBytes: GIB + 160_000,
    bytesTransferred: 0,
    transferRate: 24_000_000,
    sending: {
      parts: 300,
      totalParts: 750,
      bytes: 0,
      totalBytes: 4 * SIA_OPTIMAL_DATA_BYTES,
      elapsedMs: 62_000,
      itemIds: ['item-file-big.bin']
    },
    sendingBlocks: [
      {
        parts: 300,
        totalParts: 750,
        bytes: 0,
        totalBytes: 4 * SIA_OPTIMAL_DATA_BYTES,
        elapsedMs: 62_000,
        itemIds: ['item-file-big.bin']
      },
      {
        parts: 14,
        totalParts: 30,
        bytes: 0,
        totalBytes: SIA_OPTIMAL_DATA_BYTES,
        elapsedMs: 21_000,
        itemIds: manySmall.map((one) => one.id)
      }
    ]
  })
}
