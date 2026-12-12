import { expect, it, vi } from 'vitest'
import {
  createTransferStorage,
  recordConfirmedCopies,
  writeStoredCheckpoint
} from '@sozos/persist'
import type { CloudProvider } from '@sozos/cloud'
import {
  ExecutionStatus,
  ItemState,
  Placement,
  PlanMechanism,
  SelectionKind,
  OUTCOME
} from '@sozos/contracts'
import type { ByteSize, FileResource, FileWriter } from '@sozos/contracts'
import { History } from '@/lib/incremental'
import { installTestLocks } from '@/__tests__/test-utils/locks'
import { compactFinishedImports } from '@/lib/saved-imports'
import { scanIncremental } from '@/lib/incremental'

const binding = {
  adapter: 'dropbox',
  deployment: 'https://example.invalid',
  principal: 'alice',
  namespace: 'home',
  root: 'root'
}
const destination = {
  ...binding,
  adapter: 'sia-storage',
  principal: 'sia-alice'
}
const file = (
  id: string,
  parentId = 'root',
  path = `/${id}`
): FileResource => ({
  id,
  parentId,
  name: id,
  path,
  size: 10 as ByteSize,
  modifiedTime: 1,
  mimeType: 'text/plain',
  revision: 'rev1'
})

it('selects only paths not observed after a complete account-wide scan, without treating existing paths as equal content', async () => {
  const storage = await createTransferStorage('test')
  const source = {
    describe: async () => binding,
    listFolder: async function* (id: string) {
      if (id === 'root') {
        yield {
          id: 'folder',
          parentId: 'root',
          name: 'Folder',
          path: '/Folder'
        }
        yield file('old')
      }
      if (id === 'folder') yield file('new', 'folder', '/Folder/new')
    }
  } as Pick<CloudProvider, 'describe' | 'listFolder'>
  const inspectExisting = vi.fn(async (paths: readonly string[]) =>
    paths.includes('/old') ? [{ path: '/old', id: 'remote', size: 10 }] : []
  )
  const target = {
    describe: async () => destination,
    inspectExisting
  } as unknown as FileWriter
  const result = await scanIncremental(source, target, storage)
  expect(result.toImport.map((f) => f.path)).toEqual(['/Folder/new'])
  expect(
    result.observed.map((entry) => [entry.file.path, entry.history])
  ).toEqual([['/old', 'unverified']])
  expect(inspectExisting).toHaveBeenCalledWith(['/old', '/Folder/new'])
  expect(
    (await storage.getKeys()).filter((key) => key.startsWith('transfer:'))
  ).toEqual([])
})

it('checks only a verified folder subtree and compares its metadata in one destination inventory refresh', async () => {
  const storage = await createTransferStorage('test')
  const listFolder = vi.fn(async function* (id: string) {
    if (id === 'root') {
      yield { id: 'photos', parentId: 'root', name: 'Photos', path: '/Photos' }
      yield { id: 'other', parentId: 'root', name: 'Other', path: '/Other' }
    } else if (id === 'photos') {
      yield {
        id: 'trip',
        parentId: 'photos',
        name: 'Trip',
        path: '/Photos/Trip'
      }
    } else if (id === 'trip') {
      for (let index = 0; index < 101; index++)
        yield file(`image-${index}`, 'trip', `/Photos/Trip/image-${index}`)
    }
  })
  const inspectExisting = vi.fn(async (paths: readonly string[]) =>
    paths.includes('/Photos/Trip/image-0')
      ? [{ id: 'sia-version', path: '/Photos/Trip/image-0', size: 10 }]
      : []
  )
  const result = await scanIncremental(
    { describe: async () => binding, listFolder } as unknown as CloudProvider,
    {
      describe: async () => destination,
      inspectExisting
    } as unknown as FileWriter,
    storage,
    {
      folder: {
        id: 'trip',
        parentId: 'photos',
        name: 'Trip',
        path: '/Photos/Trip'
      }
    }
  )
  expect(listFolder.mock.calls.map((call) => call[0])).toEqual([
    'root',
    'photos',
    'trip'
  ])
  expect(inspectExisting).toHaveBeenCalledOnce()
  expect(inspectExisting.mock.calls[0]?.[0]).toHaveLength(101)
  expect(result.scannedCount).toBe(101)
  expect(result.observed.map((entry) => entry.file.path)).toEqual([
    '/Photos/Trip/image-0'
  ])
  expect(result.toImport.map((entry) => entry.path)).toHaveLength(100)
  expect(
    result.toImport.every((entry) => entry.path.startsWith('/Photos/Trip/'))
  ).toBe(true)
})

it('rejects a stale or moved folder instead of comparing files under a forged path', async () => {
  const storage = await createTransferStorage('test')
  const listFolder = vi.fn(async function* (id: string) {
    if (id === 'root')
      yield { id: 'photos', parentId: 'root', name: 'Photos', path: '/Photos' }
    if (id === 'photos')
      yield {
        id: 'moved',
        parentId: 'photos',
        name: 'Trip',
        path: '/Photos/Trip'
      }
  })
  const inspectExisting = vi.fn(async () => [])
  await expect(
    scanIncremental(
      { describe: async () => binding, listFolder } as unknown as CloudProvider,
      {
        describe: async () => destination,
        inspectExisting
      } as unknown as FileWriter,
      storage,
      {
        folder: {
          id: 'trip',
          parentId: 'photos',
          name: 'Trip',
          path: '/Photos/Trip'
        }
      }
    )
  ).rejects.toThrow(/folder.*changed/i)
  expect(inspectExisting).not.toHaveBeenCalled()
})

it('reports a source change only from a copy recorded between these two accounts', async () => {
  const storage = await createTransferStorage('test')
  const reviewed = file('old')
  await recordConfirmedCopies(storage, {
    source: binding,
    destination,
    copies: [
      {
        fileId: reviewed.id,
        path: reviewed.path,
        size: reviewed.size,
        modifiedTime: reviewed.modifiedTime,
        revision: reviewed.revision ?? null,
        converted: false,
        confirmedAt: 10
      }
    ]
  })
  let current = reviewed
  const source = {
    describe: async () => binding,
    listFolder: async function* () {
      yield current
    }
  } as Pick<CloudProvider, 'describe' | 'listFolder'>
  const target = {
    describe: async () => destination,
    inspectExisting: async () => [{ path: '/old', id: 'remote', size: 10 }]
  } as unknown as FileWriter
  expect(
    (await scanIncremental(source, target, storage)).observed[0]?.history
  ).toBe(History.UnchangedSource)
  current = { ...current, revision: 'rev2' }
  expect(
    (await scanIncremental(source, target, storage)).observed[0]?.history
  ).toBe(History.ChangedSource)
})

it('never sharpens a hint with a copy recorded between other accounts', async () => {
  const storage = await createTransferStorage('test')
  const reviewed = file('old')
  const copy = {
    fileId: reviewed.id,
    path: reviewed.path,
    size: reviewed.size,
    modifiedTime: reviewed.modifiedTime,
    revision: reviewed.revision ?? null,
    converted: false,
    confirmedAt: 10
  }
  await recordConfirmedCopies(storage, {
    source: { ...binding, principal: 'someone-else' },
    destination,
    copies: [copy]
  })
  const source = {
    describe: async () => binding,
    listFolder: async function* () {
      yield reviewed
    }
  } as Pick<CloudProvider, 'describe' | 'listFolder'>
  const target = {
    describe: async () => destination,
    inspectExisting: async () => [{ path: '/old', id: 'remote', size: 10 }]
  } as unknown as FileWriter
  expect(
    (await scanIncremental(source, target, storage)).observed[0]?.history
  ).toBe('unverified')
})

it('compares a converted document by revision, not by the bound its listing shows', async () => {
  const storage = await createTransferStorage('test')
  // The ledger holds the length review measured; the listing only knows a bound.
  const planned: FileResource = {
    ...file('doc', 'root', '/Budget.docx'),
    name: 'Budget.docx',
    size: 4321 as ByteSize,
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    revision: 'v3',
    converted: { from: 'google-doc', label: 'Google Doc' }
  }
  await recordConfirmedCopies(storage, {
    source: binding,
    destination,
    copies: [
      {
        fileId: planned.id,
        path: planned.path,
        size: planned.size,
        modifiedTime: planned.modifiedTime,
        revision: planned.revision ?? null,
        converted: true,
        confirmedAt: 10
      }
    ]
  })
  let current: FileResource = { ...planned, size: 0 as ByteSize }
  const source = {
    describe: async () => binding,
    listFolder: async function* () {
      yield current
    }
  } as Pick<CloudProvider, 'describe' | 'listFolder'>
  const target = {
    describe: async () => destination,
    inspectExisting: async () => [
      { path: '/Budget.docx', id: 'remote', size: 4321 }
    ]
  } as unknown as FileWriter
  expect(
    (await scanIncremental(source, target, storage)).observed[0]?.history
  ).toBe(History.UnchangedSource)
  current = { ...current, revision: 'v4' }
  expect(
    (await scanIncremental(source, target, storage)).observed[0]?.history
  ).toBe(History.ChangedSource)
})

it('fails closed on a cyclic source hierarchy before accepting a partial scan', async () => {
  const storage = await createTransferStorage('test')
  const source = {
    describe: async () => binding,
    listFolder: async function* (id: string) {
      if (id === 'root')
        yield {
          id: 'folder',
          parentId: 'root',
          name: 'Folder',
          path: '/Folder'
        }
      else
        yield {
          id: 'root',
          parentId: 'folder',
          name: 'Back',
          path: '/Folder/Back'
        }
    }
  } as Pick<CloudProvider, 'describe' | 'listFolder'>
  const inspectExisting = vi.fn(async () => [])
  await expect(
    scanIncremental(
      source,
      {
        describe: async () => destination,
        inspectExisting
      } as unknown as FileWriter,
      storage
    )
  ).rejects.toThrow(/folder’s contents couldn’t be checked safely/i)
  expect(inspectExisting).not.toHaveBeenCalled()
})

it('rejects a scan when its account binding changes before publication', async () => {
  const storage = await createTransferStorage('test')
  const describe = vi
    .fn()
    .mockResolvedValueOnce(binding)
    .mockResolvedValueOnce({ ...binding, principal: 'another-account' })
  const source = {
    describe,
    listFolder: async function* () {
      yield file('new')
    }
  } as Pick<CloudProvider, 'describe' | 'listFolder'>
  const target = {
    describe: async () => destination,
    inspectExisting: async () => []
  } as unknown as FileWriter
  await expect(scanIncremental(source, target, storage)).rejects.toThrow(
    /account changed/i
  )
})

it('does not publish a partial selection when a provider omits unsupported entries', async () => {
  const storage = await createTransferStorage('test')
  const source = {
    describe: async () => binding,
    listFolder: async function* (
      _id: string,
      _path: string,
      onUnsupported?: (message: string) => void
    ) {
      yield file('new')
      onUnsupported?.('Some files cannot be listed')
    }
  } as Pick<CloudProvider, 'describe' | 'listFolder'>
  const inspectExisting = vi.fn(async () => [])
  await expect(
    scanIncremental(
      source,
      {
        describe: async () => destination,
        inspectExisting
      } as unknown as FileWriter,
      storage
    )
  ).rejects.toThrow(/incomplete/i)
  expect(inspectExisting).not.toHaveBeenCalled()
})

it('does not call an incomplete destination inventory a new-only selection', async () => {
  const storage = await createTransferStorage('test')
  const source = {
    describe: async () => binding,
    listFolder: async function* () {
      yield file('new')
    }
  } as Pick<CloudProvider, 'describe' | 'listFolder'>
  const target = {
    describe: async () => destination,
    inspectExisting: async () => {
      throw new Error('inventory unavailable')
    }
  } as unknown as FileWriter
  await expect(scanIncremental(source, target, storage)).rejects.toThrow(
    'inventory unavailable'
  )
})

it('answers the file check from a finished import that kept only its confirmations', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    const reviewed = file('old')
    // Written with the app's own writer, so the shape under test is the shape
    // the app stores: a finished import that kept only what it confirmed.
    await writeStoredCheckpoint(storage, {
      plan: {
        id: 'prior',
        mechanism: PlanMechanism.Bytes,
        placement: Placement.PreservePath,
        source: binding,
        destination,
        itemCount: 1,
        totalSize: 10,
        createdAt: 1,
        updatedAt: 1,
        items: [
          {
            id: 'item',
            state: ItemState.Completed,
            outcome: { kind: OUTCOME.committed },
            retryCount: 0,
            selection: { kind: SelectionKind.File, file: reviewed }
          }
        ]
      },
      status: ExecutionStatus.Completed,
      savedAt: 10,
      writePlan: true,
      dirty: [0]
    })
    await compactFinishedImports(storage)
    // The journal is gone and the answer it supported remains.
    expect(
      (await storage.getKeys()).filter((key) => key.startsWith('transfer:'))
    ).toEqual([])
    let current = reviewed
    const source = {
      describe: async () => binding,
      listFolder: async function* () {
        yield current
      }
    } as Pick<CloudProvider, 'describe' | 'listFolder'>
    const target = {
      describe: async () => destination,
      inspectExisting: async () => [{ path: '/old', id: 'remote', size: 10 }]
    } as unknown as FileWriter
    expect(
      (await scanIncremental(source, target, storage)).observed[0]?.history
    ).toBe(History.UnchangedSource)
    current = { ...current, revision: 'rev2' }
    expect(
      (await scanIncremental(source, target, storage)).observed[0]?.history
    ).toBe(History.ChangedSource)
  } finally {
    restore()
    await storage.dispose()
  }
})
