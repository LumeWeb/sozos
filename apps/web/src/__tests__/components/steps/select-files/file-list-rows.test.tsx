import { FolderSelection } from '@/components/steps/select-files/folder-state'
import { expect, it, vi } from 'vitest'
import type {
  FileConversion,
  FileResource,
  FolderResource,
  ResourceEntry
} from '@sozos/contracts'
import { FileList } from '@/components/steps/select-files/FileList'
import type { FileSelection } from '@/components/steps/select-files/use-file-selection'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'

/**
 * What the rows promise.
 *
 * A folder's box decides nothing: it shows what the selection already holds, so "partly picked" has to survive as its own state, and the buttons
 * beside it have to say which direction they move the selection. A file the
 * import cannot carry is drawn unusable and cannot be pressed into a selection.
 */

const folder = (id: string, path: string): FolderResource => ({
  id,
  name: id,
  path,
  parentId: 'root',
  childCount: 0
})
const file = (
  id: string,
  path: string,
  extra: Partial<FileResource> = {}
): FileResource => ({
  id,
  name: id,
  path,
  size: 2_048 as FileResource['size'],
  modifiedTime: 1,
  mimeType: 'text/plain',
  parentId: 'root',
  ...extra
})

function selection(overrides: Partial<FileSelection> = {}): FileSelection {
  return {
    selectedFiles: [],
    selectedPaths: new Set<string>(),
    notice: null,
    skipped: [],
    busyFolderId: null,
    scanning: false,
    scannedCount: 0,
    folderState: () => FolderSelection.None,
    toggleFile: vi.fn(),
    selectFolder: vi.fn(async () => {}),
    removeFolder: vi.fn(),
    selectEverything: vi.fn(async () => {}),
    stopScan: vi.fn(),
    replaceSelection: vi.fn(),
    clear: vi.fn(),
    ...overrides
  }
}

async function list(
  items: ResourceEntry[],
  choice: Partial<FileSelection> = {}
) {
  return await render(
    <FileList
      items={new Map([['root', items]])}
      rootId="root"
      expandedIds={new Set()}
      loadingIds={new Set()}
      selection={selection(choice)}
      onExpand={() => {}}
    />
  )
}

it('draws a folder as partly picked, and offers both directions', async () => {
  const removeFolder = vi.fn()
  const selectFolder = vi.fn(async () => {})
  await list([folder('Photos', '/Photos')], {
    folderState: () => FolderSelection.Some,
    selectFolder,
    removeFolder
  })

  const box = page
    .getByRole('checkbox', { name: 'Select Photos folder' })
    .element()
  expect(box.getAttribute('aria-checked')).toBe('mixed')
  const row = page
    .getByRole('checkbox', { name: 'Select Photos folder' })
    .element()
    .closest('[data-slot="folder-row"]') as HTMLElement
  await userEvent.click(
    page
      .elementLocator(row)
      .getByRole('button', { name: 'Select all files in Photos' })
  )
  expect(selectFolder).toHaveBeenCalledOnce()
  await userEvent.click(
    page
      .elementLocator(row)
      .getByRole('button', { name: 'Remove selected files in Photos' })
  )
  expect(removeFolder).toHaveBeenCalledOnce()
})

it('drops the "Select folder" press once every file under it is picked', async () => {
  await list([folder('Photos', '/Photos')], {
    folderState: () => FolderSelection.All
  })
  const row = page
    .getByRole('checkbox', { name: 'Select Photos folder' })
    .element()
    .closest('[data-slot="folder-row"]') as HTMLElement
  await expect
    .element(
      page.elementLocator(row).getByRole('button', {
        name: 'Select all files in Photos'
      })
    )
    .not.toBeInTheDocument()
  await expect
    .element(
      page.elementLocator(row).getByRole('button', {
        name: 'Remove selected files in Photos'
      })
    )
    .toBeVisible()
})

it('offers no removal on a folder with nothing picked', async () => {
  await list([folder('Photos', '/Photos')])
  const row = page
    .getByRole('checkbox', { name: 'Select Photos folder' })
    .element()
    .closest('[data-slot="folder-row"]') as HTMLElement
  await expect
    .element(
      page.elementLocator(row).getByRole('button', {
        name: 'Remove selected files in Photos'
      })
    )
    .not.toBeInTheDocument()
})

it('picks and unpicks one file, and says what a converted file is worth', async () => {
  const toggleFile = vi.fn()
  const converted = file('Report', '/Report', {
    size: 0 as FileResource['size'],
    converted: {
      from: 'application/vnd.google-apps.document',
      label: 'Google Doc'
    } as FileConversion
  })
  await list([file('Notes', '/Notes'), converted], { toggleFile })

  await userEvent.click(page.getByRole('checkbox', { name: 'Select Notes' }))
  expect(toggleFile).toHaveBeenCalledWith(
    expect.objectContaining({ path: '/Notes' })
  )
  await expect.element(page.getByText('2 KB')).toBeVisible()
  // A converted document has no length until review produces one, so the row
  // cannot claim a size it does not have.
  await expect.element(page.getByText('converted')).toBeVisible()
  expect(
    page
      .getByRole('checkbox', { name: 'Select Report' })
      .element()
      .getAttribute('aria-disabled')
  ).toBeNull()
})

it('leaves a file the import cannot carry unpickable and says why', async () => {
  const toggleFile = vi.fn()
  await list([file('Empty', '/Empty', { size: 0 as FileResource['size'] })], {
    toggleFile
  })
  // A box that cannot be pressed is disabled, not merely quiet: the browser
  // refuses the press, which is the behavior the row promises.
  await expect
    .element(page.getByRole('checkbox', { name: 'Select Empty' }))
    .toHaveAttribute('aria-disabled', 'true')
  await expect.element(page.getByText('Empty or size unknown')).toBeVisible()
  expect(toggleFile).not.toHaveBeenCalled()
})

it('opens and closes a folder from the row', async () => {
  const onExpand = vi.fn()
  await render(
    <FileList
      items={new Map([['root', [folder('Photos', '/Photos')]]])}
      rootId="root"
      expandedIds={new Set()}
      loadingIds={new Set()}
      selection={selection()}
      onExpand={onExpand}
    />
  )
  const open = page.getByRole('button', { name: 'Open Photos' }).element()
  expect(open.getAttribute('aria-expanded')).toBe('false')
  await userEvent.click(open)
  expect(onExpand).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'Photos' })
  )
})

it('waits on every folder box while one folder is being read', async () => {
  await list([folder('Photos', '/Photos'), folder('Work', '/Work')], {
    busyFolderId: 'Photos'
  })
  expect(
    page
      .getByRole('checkbox', { name: 'Select Work folder' })
      .element()
      .getAttribute('aria-disabled')
  ).toBe('true')
})

it('draws a folder once when the drive answers a loop', async () => {
  // A listing admits A -> B and B -> A, because neither child repeats its own
  // folder. Following the loop again would never return.
  const a = folder('a', '/a')
  const b = folder('b', '/b')
  await render(
    <FileList
      items={
        new Map<string, ResourceEntry[]>([
          ['root', [a]],
          ['a', [b]],
          ['b', [a]]
        ])
      }
      rootId="root"
      expandedIds={new Set(['a', 'b'])}
      loadingIds={new Set()}
      selection={selection()}
      onExpand={() => {}}
    />
  )
  const drawn = page
    .getByRole('group', { name: 'Files in your drive' })
    .element()
    .querySelectorAll('[data-slot="folder-row"]')
  expect(
    [...drawn].map((row) =>
      row.querySelector('button')?.getAttribute('aria-label')
    )
  ).toEqual(['Close a', 'Close b'])
})

it('waits for a whole-drive walk before taking a row press', async () => {
  // The walk ends by writing the selection it collected, so a press made during it
  // would be undone without a word.
  await render(
    <FileList
      items={new Map([['root', [file('a', '/a')]]])}
      rootId="root"
      expandedIds={new Set()}
      loadingIds={new Set()}
      selection={selection({ scanning: true })}
      onExpand={() => {}}
    />
  )
  await expect
    .element(page.getByRole('checkbox', { name: 'Select a' }))
    .toBeDisabled()
})
