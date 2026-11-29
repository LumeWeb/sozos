import type { Meta, StoryObj } from '@storybook/react-vite'
import type {
  ByteSize,
  FileResource,
  FolderResource,
  ResourceEntry
} from '@sozos/contracts'
import { FileList } from '@/components/steps/select-files/FileList'
import { FolderSelection } from '@/components/steps/select-files/folder-state'
import type { FileSelection } from '@/components/steps/select-files/use-file-selection'

/**
 * The list of what the drive holds, before anything is copied.
 *
 * Four stories, one per reading the screen has to show correctly: a closed
 * folder, a folder whose every file is carried, a folder with some carried (the
 * box summarises, it does not remember), and a file the import cannot carry,
 * with its reason.
 */
const meta = {
  title: 'Picker/File list',
  component: FileList,
  // Rendered inside the frame the app gives it, so the edge is the app's edge.
  parameters: { frame: 'file-main' }
} satisfies Meta<typeof FileList>

export default meta
type Story = StoryObj<typeof meta>

function folder(name: string, path: string, parentId = 'root'): FolderResource {
  return { id: path, name, path, parentId }
}

function file(
  name: string,
  path: string,
  parentId: string,
  size: number
): FileResource {
  return {
    id: path,
    name,
    path,
    parentId,
    size: size as ByteSize,
    modifiedTime: 1,
    mimeType: 'image/jpeg'
  }
}

const plants = folder('folder-0', '/synthetic')
const flowers = folder('folder-1', '/synthetic/folder-1', '/synthetic')
const acca = file(
  'file-a.bin',
  '/synthetic/folder-1/file-a.bin',
  '/synthetic/folder-1',
  900_000
)
const bees = file('file-b.bin', '/synthetic/file-b.bin', '/synthetic', 40_000)
const huge = file(
  'file-c.webm',
  '/synthetic/file-c.webm',
  '/synthetic',
  137_500_000
)

const items = new Map<string, ResourceEntry[]>([
  ['root', [plants, huge]],
  ['/synthetic', [flowers, bees]],
  ['/synthetic/folder-1', [acca]]
])

function selection(overrides: Partial<FileSelection> = {}): FileSelection {
  return {
    selectedFiles: [],
    selectedPaths: new Set<string>(),
    notice: null,
    error: null,
    busyFolderId: null,
    scanning: false,
    scannedCount: 0,
    folderState: () => FolderSelection.None,
    ...overrides
  } as FileSelection
}

export const AClosedFolderIsOneRow: Story = {
  args: {
    items,
    rootId: 'root',
    expandedIds: new Set<string>(),
    loadingIds: new Set<string>(),
    selection: selection(),
    onExpand: () => {}
  }
}

export const AnOpenFolderShowsWhatItHolds: Story = {
  args: {
    items,
    rootId: 'root',
    expandedIds: new Set(['/synthetic', '/synthetic/folder-1']),
    loadingIds: new Set<string>(),
    selection: selection({
      selectedFiles: [acca, bees],
      selectedPaths: new Set([acca.path, bees.path]),
      folderState: () => FolderSelection.All
    }),
    onExpand: () => {}
  }
}

// Some files under this folder are picked and some are not, so its box is a
// summary of the rows beneath it.
export const APartlyPickedFolderSaysSo: Story = {
  args: {
    items,
    rootId: 'root',
    expandedIds: new Set(['/synthetic']),
    loadingIds: new Set<string>(),
    selection: selection({
      selectedFiles: [bees],
      selectedPaths: new Set([bees.path]),
      folderState: (entry) =>
        entry.path === '/synthetic'
          ? FolderSelection.Some
          : FolderSelection.None
    }),
    onExpand: () => {}
  }
}

// A folder whose contents are being walked keeps its rows still and says which
// one is busy, so nothing looks clickable while it is not.
export const AFolderThatIsStillBeingRead: Story = {
  args: {
    items,
    rootId: 'root',
    expandedIds: new Set(['/synthetic']),
    loadingIds: new Set(['/synthetic/folder-1']),
    selection: selection({
      busyFolderId: '/synthetic/folder-1',
      scanning: true,
      scannedCount: 12
    }),
    onExpand: () => {}
  }
}
