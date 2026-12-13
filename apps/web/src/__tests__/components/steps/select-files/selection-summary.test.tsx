import { FolderSelection } from '@/components/steps/select-files/folder-state'
import { expect, it, vi } from 'vitest'
import type { FileConversion, FileResource } from '@sozos/contracts'
import {
  BrowseToolbar,
  ContinueBar,
  describeSelectionSize
} from '@/components/steps/select-files/SelectionControls'
import type { FileSelection } from '@/components/steps/select-files/use-file-selection'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'

/**
 * What the summary promises.
 *
 * The continue press opens a destination check, so it may only be offered for a
 * selection that has stopped moving. And a total that includes a document whose
 * length nobody knows yet must not read as exact.
 */

const file = (
  id: string,
  size: number,
  converted?: FileConversion
): FileResource => ({
  id,
  name: id,
  path: `/${id}`,
  size: size as FileResource['size'],
  modifiedTime: 1,
  mimeType: 'text/plain',
  parentId: 'root',
  ...(converted ? { converted } : {})
})
const googleDoc = {
  from: 'application/vnd.google-apps.document',
  label: 'Google Doc'
}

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

it('counts only the files whose length is already known', async () => {
  expect(describeSelectionSize([file('a', 2_048), file('b', 2_048)])).toBe(
    '4 KB'
  )
  expect(
    describeSelectionSize([file('a', 2_048, googleDoc), file('b', 2_048)])
  ).toBe('at least 2 KB')
  expect(describeSelectionSize([file('a', 0, googleDoc)])).toBe(
    'sizes confirmed at review'
  )
})

it('refuses the review until the drive has stopped moving', async () => {
  const onReview = vi.fn()
  const picked = [file('a', 2_048)]
  const { rerender } = await render(
    <ContinueBar
      selection={selection({ selectedFiles: picked })}
      waiting
      onReview={onReview}
    />
  )
  const status = page
    .getByRole('status', { name: 'Selected file count' })
    .element()
  expect(status.textContent).toBe('Checking your drive…')
  expect(
    (
      page
        .getByRole('button', {
          name: 'Review selected files →'
        })
        .element() as HTMLButtonElement
    ).disabled
  ).toBe(true)

  await rerender(
    <ContinueBar
      selection={selection({ selectedFiles: picked })}
      waiting={false}
      onReview={onReview}
    />
  )
  expect(status.textContent).toBe('1 file selected')
  await expect
    .element(page.getByText(/2 KB · Review before copying/))
    .toBeVisible()
  await userEvent.click(
    page.getByRole('button', { name: 'Review selected files →' })
  )
  expect(onReview).toHaveBeenCalledOnce()
})

it('refuses the review while a folder is being read', async () => {
  // The folder walk replaces the selection when it finishes, so a review opened now
  // would start from files that are about to change.
  const onReview = vi.fn()
  await render(
    <ContinueBar
      selection={selection({
        selectedFiles: [file('a', 2_048)],
        busyFolderId: 'folder'
      })}
      waiting={false}
      onReview={onReview}
    />
  )
  expect(
    page.getByRole('status', { name: 'Selected file count' }).element()
      .textContent
  ).toBe('Checking your drive…')
  expect(
    (
      page
        .getByRole('button', { name: 'Review selected files →' })
        .element() as HTMLButtonElement
    ).disabled
  ).toBe(true)
})

it('offers nothing to review when nothing is picked', async () => {
  await render(
    <ContinueBar selection={selection()} waiting={false} onReview={() => {}} />
  )
  await expect
    .element(page.getByRole('status', { name: 'Selected file count' }))
    .toHaveTextContent('0 files selected')
  expect(
    (
      page
        .getByRole('button', {
          name: 'Review selected files →'
        })
        .element() as HTMLButtonElement
    ).disabled
  ).toBe(true)
})

it('stands aside while a whole-drive walk is running', async () => {
  await render(
    <ContinueBar
      selection={selection({
        selectedFiles: [file('a', 2_048)],
        scanning: true
      })}
      waiting={false}
      onReview={() => {}}
    />
  )
  expect(
    (
      page
        .getByRole('button', {
          name: 'Review selected files →'
        })
        .element() as HTMLButtonElement
    ).disabled
  ).toBe(true)
})

it('leaves select-all and clear to the walk, and the search box always live', async () => {
  const selectEverything = vi.fn(async () => {})
  const clear = vi.fn()
  const onSearch = vi.fn()
  const { rerender } = await render(
    <BrowseToolbar
      selection={selection()}
      itemCount={2}
      waiting
      search=""
      onSearch={onSearch}
    />
  )
  await expect.element(page.getByText('2 items here')).toBeVisible()
  expect(
    (
      page
        .getByRole('button', {
          name: 'Select all files'
        })
        .element() as HTMLButtonElement
    ).disabled
  ).toBe(true)
  expect(
    (page.getByRole('button', { name: 'Clear' }).element() as HTMLButtonElement)
      .disabled
  ).toBe(true)

  await rerender(
    <BrowseToolbar
      selection={selection({
        selectedFiles: [file('a', 2_048)],
        selectEverything,
        clear
      })}
      itemCount={2}
      waiting={false}
      search=""
      onSearch={onSearch}
    />
  )
  await userEvent.click(page.getByRole('button', { name: 'Select all files' }))
  expect(selectEverything).toHaveBeenCalledOnce()
  await userEvent.click(page.getByRole('button', { name: 'Clear' }))
  expect(clear).toHaveBeenCalledOnce()
  await userEvent.type(
    page.getByRole('textbox', { name: 'Search files across your drive' }),
    'x'
  )
  expect(onSearch).toHaveBeenCalledWith('x')
})

it('lets a whole-drive walk be stopped while it runs', async () => {
  const stopScan = vi.fn()
  await render(
    <BrowseToolbar
      selection={selection({ scanning: true, stopScan })}
      itemCount={2}
      waiting={false}
      search=""
      onSearch={vi.fn()}
    />
  )
  // A walk that can take minutes is a walk somebody changes their mind about, and
  // the only press that stopped it before was Clear, which is disabled until
  // something is selected.
  await expect
    .element(page.getByRole('button', { name: 'Stop selecting' }))
    .toBeVisible()
  await userEvent.click(page.getByRole('button', { name: 'Stop selecting' }))
  expect(stopScan).toHaveBeenCalledOnce()
})
