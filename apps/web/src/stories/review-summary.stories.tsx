import type { Meta, StoryObj } from '@storybook/react-vite'
import {
  ItemState,
  PlanMechanism,
  Placement,
  SelectionKind,
  type ByteSize,
  type ByteTransferPlan,
  type FileResource
} from '@sozos/contracts'
import { ReviewSummary } from '@/components/steps/review/ReviewSummary'

/**
 * The numbers a person checks before paying for a copy. Each story is one
 * decision the summary has to get right: a block costs the same whatever it
 * holds, a plan of nothing has no commits, and a saved import reports what is
 * left.
 */
const meta = {
  title: 'Review/Summary',
  component: ReviewSummary,
  args: {
    sourceName: 'Dropbox',
    destinationName: 'Sia app',
    groupedReplacements: true
  },
  // Rendered inside the frame the app gives it, so the edge is the app's edge.
  parameters: { frame: 'panel' }
} satisfies Meta<typeof ReviewSummary>

export default meta
type Story = StoryObj<typeof meta>

function file(id: string, size: number, path = `/${id}.bin`): FileResource {
  return {
    id,
    name: path.slice(1),
    path,
    parentId: 'root',
    size: size as ByteSize,
    modifiedTime: 1,
    mimeType: 'application/octet-stream'
  }
}

const binding = {
  adapter: 'dropbox',
  deployment: 'https://fixture.invalid',
  principal: 'owner',
  namespace: 'home',
  root: 'root'
}

function plan(files: FileResource[], completed = 0): ByteTransferPlan {
  return {
    id: 'story',
    itemCount: files.length,
    totalSize: files.reduce((sum, entry) => sum + entry.size, 0) as ByteSize,
    createdAt: 1,
    updatedAt: 1,
    mechanism: PlanMechanism.Bytes,
    placement: Placement.PreservePath,
    source: binding,
    destination: { ...binding, adapter: 'sia-storage' },
    items: files.map((entry, index) => ({
      id: `item-${entry.id}`,
      state: index < completed ? ItemState.Completed : ItemState.Pending,
      retryCount: 0,
      selection: { kind: SelectionKind.File, file: entry }
    }))
  } as ByteTransferPlan
}

// One small file still costs a whole block; the unused capacity is the number
// that decides whether an import is worth starting.
export const OneSmallFile: Story = {
  args: { plan: plan([file('note', 10 * 1024)]), files: [] }
}

// Files under the block size travel together, so eight files are one commit,
// not eight.
export const ManySmallFilesTravelTogether: Story = {
  args: {
    plan: plan(
      Array.from({ length: 8 }, (_, index) => file(`part-${index}`, 900 * 1024))
    ),
    files: []
  }
}

// A large file is its own commit, because a bin is dispatched whole.
export const OneLargeFileIsItsOwnCommit: Story = {
  args: { plan: plan([file('video', 300 * 1024 * 1024)]), files: [] }
}

// A saved import reports the files a rerun will copy, not the ones that landed.
export const SavedImportReportsWhatIsLeft: Story = {
  args: {
    plan: plan([file('done', 10), file('waiting', 20)], 1),
    files: [],
    sourceName: 'Dropbox (resumed)'
  }
}

// Nothing chosen yet: no commits, and no size to promise.
export const NothingChosenYet: Story = {
  args: { plan: null, files: [] }
}

// Exactly on the block boundary: the forecast must not claim a second block for
// a file that fits, nor hide one that does not.
export const AFileOnTheBlockBoundary: Story = {
  args: { plan: plan([file('edge', 40 * 1024 * 1024)]), files: [] }
}
