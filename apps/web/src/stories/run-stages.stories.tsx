import type { Meta, StoryObj } from '@storybook/react-vite'
import {
  ItemState,
  SelectionKind,
  type ByteSize,
  type FileResource,
  type TransferProgress
} from '@sozos/contracts'
import { RunFileList } from '@/components/steps/transfer/RunFileList'

/**
 * The per-file stage list, one story per thing a person needs to see: a file
 * that is being sent, files waiting behind the block, a commit that failed for
 * the whole group, and a run that finished with something unaccounted for.
 *
 * Waiting and running are different lists: a row that says "waiting" must not
 * animate like one that is moving. The tests that protect that live beside the
 * component. These stories are the visual half of the same claim.
 */
// Fixture names mean nothing: a story is committed and screenshotted, and a
// plausible file name could be taken for real.
const meta = {
  title: 'Import/Run stages',
  component: RunFileList,
  args: {
    isExecuting: true,
    pausing: false,
    previewStates: {},
    // A block is one slab's payload: forty mebibytes, as the app passes it.
    slabBytes: 40 * 1024 * 1024,
    groupedReplacements: true
  },
  // Rendered inside the frame the app gives it, so the edge is the app's edge.
  parameters: { frame: 'panel' }
} satisfies Meta<typeof RunFileList>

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
    mimeType: 'image/jpeg'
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

const items = [
  item('file-a.bin', 900_000, ItemState.Completed),
  item('file-b.bin', 40_000, ItemState.InProgress),
  item('file-c.bin', 40_000, ItemState.Pending),
  item('file-d.bin', 137_500_000, ItemState.Pending)
]

function progress(overrides: Partial<TransferProgress>): TransferProgress {
  return {
    completedCount: 1,
    failedCount: 0,
    skippedCount: 0,
    pendingCount: 3,
    unknownCount: 0,
    bytesTransferred: 900_000,
    totalBytes: 137_980_000,
    transferRate: 1_200_000,
    ...overrides
  } as TransferProgress
}

// One file is moving; the rest share its block or wait behind the big one.
export const OneFileMoving: Story = {
  args: { items: items as never, progress: progress({}) }
}

// Nothing is running yet: the same rows, every one of them still pending.
export const NothingStartedYet: Story = {
  args: {
    items: items.map((entry) => ({
      ...entry,
      state: ItemState.Pending
    })) as never,
    progress: null,
    isExecuting: false
  }
}

// A commit fails for the group it carried, so the row names the block.
export const ABlockThatCouldNotCommit: Story = {
  args: {
    items: items as never,
    progress: progress({
      failedCount: 1,
      blockFailure: {
        count: 2,
        itemIds: ['item-file-c.bin', 'item-file-b.bin']
      }
    })
  }
}

// The run stopped with a copy nobody can account for; that is a distinct state
// from a failure and has to read that way.
export const StoppedWithAnUnknownWrite: Story = {
  args: {
    items: items as never,
    progress: progress({ unknownCount: 1 }),
    isExecuting: false
  }
}

// A file still being read while its block is already sending: the row prints two
// counts at once, and this is the longest line the component prints. The story is
// here at the size it ships at, narrow and wide.
export const AFileReadingWhileItsBlockSends: Story = {
  args: {
    items: [item('file-a.bin', 985_200_000, ItemState.InProgress)] as never,
    progress: progress({
      completedCount: 0,
      pendingCount: 1,
      totalBytes: 985_200_000,
      bytesTransferred: 0,
      reading: { 'item-file-a.bin': 320_000_000 },
      sending: {
        itemIds: ['item-file-a.bin'],
        parts: 204,
        totalParts: 750,
        v2: 0,
        elapsedMs: 42_000
      }
    } as never)
  }
}
