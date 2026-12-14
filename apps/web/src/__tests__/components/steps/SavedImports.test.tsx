import { afterEach, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { Storage } from 'unstorage'
import { createTransferStorage, writeStoredCheckpoint } from '@sozos/persist'
import type * as persist from '@sozos/persist'
import {
  ItemState,
  NOT_COMMITTED,
  OUTCOME,
  PlanMechanism,
  Placement,
  SelectionKind,
  type FileTransferItem,
  type ByteSize,
  type TransferCheckpoint
} from '@sozos/contracts'
import { installTestLocks } from '@/__tests__/test-utils/locks'
import { SavedImports } from '@/components/steps/SavedImports'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

const { resume, refresh, failConfirmations, failRead, transferActive } =
  vi.hoisted(() => ({
    resume: vi.fn(async (_id?: string) => {}),
    refresh: vi.fn(),
    failConfirmations: { value: false },
    failRead: { value: false },
    transferActive: { value: false }
  }))

vi.mock('@/context', () => ({
  useMigration: () => ({
    beginResume: resume,
    refreshSavedImports: refresh,
    engine: transferActive.value ? { isActive: () => true } : null,
    isExecuting: false
  })
}))

vi.mock('@sozos/persist', async (importOriginal) => {
  const actual = await importOriginal<typeof persist>()
  const storage = await actual.createTransferStorage('test')
  return {
    ...actual,
    createTransferStorage: async () => ({
      ...storage,
      dispose: async () => {},
      // A store the screen cannot read is not the same as one with nothing in it.
      getKeys: async () => {
        if (failRead.value) throw new Error('store is unreadable')
        return storage.getKeys()
      },
      // A browser that cannot write a confirmation cannot compact either, which
      // is the one state where a finished record survives to be forgotten here.
      setItem: async (key: string, value: never) => {
        if (failConfirmations.value && String(key).startsWith('confirmed:')) {
          throw new Error('write failed')
        }
        return storage.setItem(key, value)
      }
    })
  }
})

const restore = installTestLocks()

afterEach(async () => {
  resume.mockClear()
  refresh.mockClear()
  failConfirmations.value = false
  failRead.value = false
  transferActive.value = false
  await (await createTransferStorage('test')).clear()
})

void restore

function checkpoint(
  id: string,
  status: 'completed' | 'paused'
): TransferCheckpoint {
  const file = {
    id: `${id}-source`,
    name: 'file.pdf',
    path: '/file.pdf',
    parentId: 'root',
    size: 10 as ByteSize,
    modifiedTime: 1,
    mimeType: 'application/pdf'
  }
  const binding = {
    adapter: 'dropbox',
    deployment: 'https://fixture.invalid',
    principal: 'owner',
    namespace: 'home',
    root: 'root'
  }
  return {
    version: 0,
    jobId: id,
    status,
    savedAt: 10,
    lastCompletedIndex: 0,
    plan: {
      id,
      itemCount: 1,
      totalSize: 10,
      createdAt: 1,
      updatedAt: 1,
      items: [
        {
          id: `${id}-item`,
          state: ItemState.Completed,
          outcome: { kind: 'committed' as const },
          retryCount: 0,
          objectId: `${id}-object`,
          selection: { kind: SelectionKind.File, file }
        }
      ],
      mechanism: PlanMechanism.Bytes,
      placement: Placement.PreservePath,
      source: binding,
      destination: { ...binding, adapter: 'sia-storage' }
    }
  } as TransferCheckpoint
}

/** A stopped import of three files, one of which the source would not open. */
function partlyRefused(id: string): TransferCheckpoint {
  const record = checkpoint(id, 'paused')
  record.plan.totalSize = 20
  const left = record.plan.items[0] as FileTransferItem
  // A file the source refused carries no object and no attempt: nothing was read.
  const refused: FileTransferItem = {
    ...left,
    id: `${id}-refused`,
    state: ItemState.Skipped,
    outcome: {
      kind: OUTCOME.knownNotCommitted,
      reason: NOT_COMMITTED.sourceReadFailed
    },
    error: 'The source would not read this file',
    selection: {
      ...left.selection,
      file: {
        ...left.selection.file,
        id: `${id}-refused-source`,
        name: 'refused.pdf',
        path: '/refused.pdf'
      }
    }
  }
  delete (refused as { objectId?: string }).objectId
  const waiting: FileTransferItem = {
    ...refused,
    id: `${id}-waiting`,
    state: ItemState.Pending,
    retryCount: 0,
    selection: {
      ...refused.selection,
      file: {
        ...refused.selection.file,
        id: `${id}-waiting-source`,
        name: 'waiting.pdf',
        path: '/waiting.pdf'
      }
    }
  }
  delete (waiting as { outcome?: unknown }).outcome
  delete (waiting as { error?: unknown }).error
  record.plan.items = [left, refused, waiting]
  record.plan.itemCount = 3
  return record
}

async function writeFixture(storage: Storage, record: TransferCheckpoint) {
  await writeStoredCheckpoint(storage, {
    plan: record.plan,
    status: record.status,
    savedAt: record.savedAt,
    writePlan: true,
    dirty: record.plan.items.map((_, index) => index)
  })
}

it('lists the work this browser still holds, not the imports it finished', async () => {
  const storage = await createTransferStorage('test')
  await writeFixture(storage, checkpoint('done', 'completed'))
  await writeFixture(storage, checkpoint('older', 'paused'))
  await storage.setItem('transfer:broken', { corrupt: true })
  await render(
    <MemoryRouter>
      <SavedImports />
    </MemoryRouter>
  )
  const list = await page.getByRole('list', { name: 'Saved imports' })
  const note = page.getByLabelText('Forgetting a record')
  await expect.element(note.getByText(/only this browser/i)).toBeVisible()
  // The finished import left a confirmation and no row.
  expect(list.getByRole('listitem').all()).toHaveLength(2)
  await expect.element(list.getByText(/Record done/)).not.toBeInTheDocument()
  expect(await storage.hasItem('transfer:done')).toBe(false)
  expect(
    (await storage.getKeys()).filter((key) => key.startsWith('confirmed:'))
  ).toHaveLength(1)
  await expect
    .element(list.getByText(/A record Sozos can’t read/))
    .toBeVisible()
  await expect.element(list.getByText(/Import stopped part-way/)).toBeVisible()
  const broken = list
    .getByText(/A record Sozos can’t read/)
    .element()
    .closest('li')!
  await expect
    .element(
      page.elementLocator(broken).getByRole('button', { name: /Forget/ })
    )
    .not.toBeInTheDocument()
  await list.getByRole('button', { name: 'Continue older' }).click()
  await vi.waitFor(() => expect(resume).toHaveBeenCalledWith('older'))
})

it('offers a distinct, confirmed cancellation only for an unstarted saved import', async () => {
  const storage = await createTransferStorage('test')
  await writeFixture(storage, checkpoint('draft', 'paused'))
  await writeFixture(storage, checkpoint('other', 'paused'))
  await render(
    <MemoryRouter>
      <SavedImports />
    </MemoryRouter>
  )
  const list = await page.getByRole('list', { name: 'Saved imports' })
  await page.getByRole('button', { name: 'Cancel draft' }).click()
  const dialog = page.getByRole('dialog')
  await expect
    .element(dialog.getByText(/check again before cancelling/i))
    .toBeVisible()
  // The dialog's description is a paragraph, so the sentences inside it are too:
  // a paragraph nested in a paragraph is markup the browser repairs and React
  // reports as a hydration error.
  expect(document.querySelectorAll('p p')).toHaveLength(0)
  expect(await storage.hasItem('transfer:draft')).toBe(true)
  await dialog.getByRole('button', { name: 'Cancel saved import' }).click()
  await vi.waitFor(async () =>
    expect(await storage.hasItem('transfer:draft')).toBe(false)
  )
  await vi.waitFor(() =>
    expect(list.getByRole('listitem').all()).toHaveLength(1)
  )
  await expect.element(list.getByText(/Record other/)).toBeVisible()
  await expect
    .element(page.getByText('Checking saved imports…'))
    .not.toBeInTheDocument()
  expect(await storage.hasItem('transfer:other')).toBe(true)
  expect(refresh).toHaveBeenCalledOnce()
})

it('does not report an empty store when the read failed', async () => {
  failRead.value = true
  await render(
    <MemoryRouter>
      <SavedImports />
    </MemoryRouter>
  )

  await expect.element(page.getByText('store is unreadable')).toBeVisible()
  await expect
    .element(page.getByText('No saved imports in this browser.'))
    .not.toBeInTheDocument()
})

it('answers a press made while a transfer is running', async () => {
  const storage = await createTransferStorage('test')
  await writeFixture(storage, checkpoint('draft', 'paused'))
  transferActive.value = true
  await render(
    <MemoryRouter>
      <SavedImports />
    </MemoryRouter>
  )
  await page.getByRole('button', { name: 'Cancel draft' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Cancel saved import' }).click()

  await expect
    .element(dialog.getByRole('alert'))
    .toHaveTextContent(
      'A transfer is running. Wait for it to finish, then try again.'
    )
  expect(await storage.hasItem('transfer:draft')).toBe(true)
})

it('forgets a finished record by hand when the automatic pass could not run', async () => {
  const storage = await createTransferStorage('test')
  await writeFixture(storage, checkpoint('done', 'completed'))
  await writeFixture(storage, checkpoint('other', 'completed'))
  // A browser that cannot write the confirmation cannot compact, so the record
  // survives to be forgotten by hand. That is the only state that offers it.
  failConfirmations.value = true
  await render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<SavedImports />} />
        <Route path="/connect" element={<p>Destination</p>} />
      </Routes>
    </MemoryRouter>
  )
  const list = await page.getByRole('list', { name: 'Saved imports' })
  await page.getByRole('button', { name: 'Forget done' }).click()
  const dialog = page.getByRole('dialog')
  await expect
    .element(dialog.getByText(/does not delete files from Sia/i))
    .toBeVisible()
  expect(await storage.hasItem('transfer:done')).toBe(true)
  await dialog.getByRole('button', { name: 'Forget local record' }).click()
  await vi.waitFor(async () =>
    expect(await storage.hasItem('transfer:done')).toBe(false)
  )
  await vi.waitFor(() =>
    expect(list.getByRole('listitem').all()).toHaveLength(1)
  )
  await expect.element(list.getByText(/Record other/)).toBeVisible()
  expect(await storage.hasItem('transfer:other')).toBe(true)
  expect(refresh).toHaveBeenCalledOnce()
})

it('says how many files a stopped import left unread', async () => {
  const storage = await createTransferStorage('test')
  await writeFixture(storage, partlyRefused('refused'))
  await render(
    <MemoryRouter>
      <SavedImports />
    </MemoryRouter>
  )
  const list = await page.getByRole('list', { name: 'Saved imports' })
  await expect.element(list.getByText(/1 of 3 files confirmed/)).toBeVisible()
  await expect.element(list.getByText(/1 couldn’t be read/)).toBeVisible()
})
