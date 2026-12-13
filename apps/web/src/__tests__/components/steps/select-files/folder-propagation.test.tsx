import { afterEach, expect, it, vi } from 'vitest'
import type { CloudProvider } from '@sozos/cloud'
import type {
  FileResource,
  FolderResource,
  ResourceEntry
} from '@sozos/contracts'
import { MigrationProvider, useMigration } from '@/context'
import type { MigrationContextValue } from '@/context'
import { installTestLocks } from '@/__tests__/test-utils/locks'
import {
  useFileSelection,
  type FileSelection
} from '@/components/steps/select-files/use-file-selection'
import { render } from 'vitest-browser-react'
import { act } from '@/__tests__/test-utils/act'

/**
 * What a selection is, once it has been made.
 *
 * Three presses have to agree: one row, one folder, and the whole drive. A
 * folder's box is only worth showing if it follows the rows underneath it, so
 * picking a folder and then removing one file has to leave the folder saying
 * "some of this". And the two refusals matter more than either: a folder the
 * walk cannot describe safely, and a folder too big to walk at all, leave the
 * selection exactly as it was.
 */

let selection: FileSelection
let migration: MigrationContextValue
let restore: (() => void) | undefined

let pickerShown = true
/** The provider's selection, read from a component that is never unmounted. */
let keeper: FileResource[] = []

function Probe() {
  selection = useFileSelection()
  migration = useMigration()
  return null
}

function Keeper() {
  keeper = useMigration().selectedFiles
  return null
}

const folder = (
  id: string,
  path: string,
  parentId = 'root'
): FolderResource => ({
  id,
  name: id,
  path,
  parentId
})
const file = (
  id: string,
  path: string,
  parentId = 'root',
  size = 2_048
): FileResource => ({
  id,
  name: id,
  path,
  size: size as FileResource['size'],
  modifiedTime: 1,
  mimeType: 'text/plain',
  parentId
})

/** A drive that answers from a listing, and refuses when told to. */
function drive(
  listing: Record<string, ResourceEntry[]>,
  refuse?: (folderId: string) => string | undefined,
  fail?: (folderId: string) => string | undefined
) {
  return {
    name: 'synthetic',
    listFolder: (
      folderId: string,
      _directory: string,
      onUnsupported?: (message: string) => void
    ) => {
      const failure = fail?.(folderId)
      if (failure) throw new Error(failure)
      const message = refuse?.(folderId)
      if (message) onUnsupported?.(message)
      const entries = listing[folderId] ?? []
      return (async function* () {
        yield* entries
      })()
    }
  } as unknown as CloudProvider
}

async function mount(provider: CloudProvider) {
  restore = installTestLocks()
  await render(
    <MigrationProvider>
      <Probe />
    </MigrationProvider>
  )
  await act(async () => {
    migration.openSource({
      provider,
      auth: { accessToken: 'synthetic', scopes: [], expiresAt: 1 }
    })
  })
}

afterEach(() => {
  restore?.()
  restore = undefined
})

it('picks a folder, then says "some of it" once one file is removed', async () => {
  await mount(
    drive({
      root: [folder('Photos', '/Photos')],
      Photos: [
        file('a', '/Photos/a', 'Photos'),
        file('b', '/Photos/b', 'Photos')
      ]
    })
  )
  const photos = folder('Photos', '/Photos')
  await act(async () => {
    await selection.selectFolder(photos)
  })
  expect(selection.selectedFiles.map((entry) => entry.path)).toEqual([
    '/Photos/a',
    '/Photos/b'
  ])
  expect(selection.folderState(photos)).toBe('all')

  await act(async () => {
    selection.toggleFile(selection.selectedFiles[0]!)
  })
  expect(selection.folderState(photos)).toBe('some')

  await act(async () => {
    selection.removeFolder(photos)
  })
  expect(selection.selectedFiles).toEqual([])
  expect(selection.folderState(photos)).toBe('none')
})

it('selects a folder of many thousands of files instead of refusing it', async () => {
  // A count is not a reason to refuse: what a person picked deliberately is not made
  // safer by telling them to pick it by hand in smaller pieces.
  const many = Array.from({ length: 6_000 }, (_, index) =>
    file(`f${index}`, `/Big/f${index}`, 'Big')
  )
  await mount(drive({ root: [folder('Big', '/Big')], Big: many }))
  await act(async () => {
    await selection.selectFolder(folder('Big', '/Big'))
  })
  expect(selection.selectedFiles).toHaveLength(6_000)
  expect(selection.notice?.message ?? '').not.toContain('Choose files manually')
})

it('refuses a listing that admits it is incomplete, and says so', async () => {
  // An incomplete page describes a different folder, so the walk stops rather than
  // importing a subset the person never chose.
  await mount(
    drive(
      {
        root: [folder('Shared', '/Shared')],
        Shared: [file('a', '/Shared/a', 'Shared')]
      },
      undefined,
      (folderId) =>
        folderId === 'Shared'
          ? 'Source listing incomplete: page 2 failed'
          : undefined
    )
  )
  await act(async () => {
    await selection.selectFolder(folder('Shared', '/Shared'))
  })
  expect(selection.notice?.message).toContain(
    'Source listing incomplete: page 2 failed'
  )
  expect(selection.selectedFiles).toEqual([])
})

it('keeps the rest of a folder when the drive could not hand over one entry', async () => {
  const refused =
    '"a/b.jpeg" was skipped: its name cannot be used in a destination path.'
  await mount(
    drive(
      {
        root: [folder('Shared', '/Shared')],
        Shared: [
          file('a', '/Shared/a', 'Shared'),
          file('b', '/Shared/b', 'Shared')
        ]
      },
      (folderId) => (folderId === 'Shared' ? refused : undefined)
    )
  )
  await act(async () => {
    await selection.selectFolder(folder('Shared', '/Shared'))
  })
  expect(selection.selectedFiles.map((entry) => entry.path)).toEqual([
    '/Shared/a',
    '/Shared/b'
  ])
  expect(selection.skipped).toEqual([refused])
  expect(selection.notice?.message).toContain('2 files in Shared selected')
})

it('selects everything importable in one press, nested folders included', async () => {
  await mount(
    drive({
      root: [file('top', '/top'), folder('Photos', '/Photos')],
      Photos: [file('inner', '/Photos/inner', 'Photos')]
    })
  )
  await act(async () => {
    await selection.selectEverything([
      file('top', '/top'),
      folder('Photos', '/Photos')
    ])
  })
  expect(selection.selectedFiles.map((entry) => entry.path).sort()).toEqual([
    '/Photos/inner',
    '/top'
  ])
  expect(selection.notice?.message).toContain('2 importable files are selected')
  expect(selection.scanning).toBe(false)
})

it('clears a selection without forgetting what a folder contains', async () => {
  await mount(
    drive({
      root: [folder('Photos', '/Photos')],
      Photos: [file('a', '/Photos/a', 'Photos')]
    })
  )
  const photos = folder('Photos', '/Photos')
  await act(async () => {
    await selection.selectFolder(photos)
  })
  await act(async () => {
    selection.clear()
  })
  expect(selection.selectedFiles).toEqual([])
  expect(selection.folderState(photos)).toBe('none')
  expect(selection.notice).toBeNull()
})

it('gives a renamed file the new path instead of both paths under one id', async () => {
  await mount(drive({ root: [] }))
  const before = file('same', '/old', 'root')
  const after = file('same', '/new', 'root')
  await act(async () => {
    selection.replaceSelection([before])
  })
  await act(async () => {
    selection.toggleFile(before)
  })
  await act(async () => {
    selection.toggleFile(after)
  })
  expect(selection.selectedFiles.map((entry) => entry.path)).toEqual(['/new'])
})

it('does not offer a file the import cannot carry', async () => {
  await mount(drive({ root: [] }))
  await act(async () => {
    selection.toggleFile(file('empty', '/empty', 'root', 0))
  })
  expect(selection.selectedFiles).toEqual([])
})

// A walk in flight is one thing at a time: the press that starts a second is the
// press that would let two answers describe one selection.
it('ignores a second whole-drive press while one is running', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const provider = {
    name: 'synthetic',
    listFolder: () =>
      (async function* () {
        await gate
        yield file('a', '/a')
      })()
  } as unknown as CloudProvider
  await mount(provider)
  let first!: Promise<void>
  act(() => {
    first = selection.selectEverything()
  })
  expect(selection.scanning).toBe(true)
  await act(async () => {
    await selection.selectEverything()
  })
  release()
  await act(async () => {
    await first
  })
  expect(selection.selectedFiles.map((entry) => entry.path)).toEqual(['/a'])
})

it('never lets an aborted walk publish over a fresh selection', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const provider = {
    name: 'synthetic',
    listFolder: () =>
      (async function* () {
        await gate
        yield file('a', '/a')
      })()
  } as unknown as CloudProvider
  await mount(provider)
  let walk!: Promise<void>
  act(() => {
    walk = selection.selectEverything()
  })
  await act(async () => {
    selection.replaceSelection([file('mine', '/mine')])
  })
  release()
  await act(async () => {
    await walk
  })
  expect(selection.selectedFiles.map((entry) => entry.path)).toEqual(['/mine'])
  vi.restoreAllMocks()
})

it('drops a folder walk that finishes after the picker is gone', async () => {
  // The walk writes into the provider's selection, which the review screen reads, so
  // an answer that arrives after the picker unmounted would speak for a screen nobody
  // is looking at.
  let answer!: () => void
  const provider = {
    name: 'synthetic',
    listFolder: () => {
      let sent = false
      return (async function* () {
        await new Promise<void>((resolve) => {
          answer = resolve
        })
        if (sent) return
        sent = true
        yield file('a', '/Photos/a', 'Photos')
      })()
    }
  } as unknown as CloudProvider
  restore = installTestLocks()
  const { rerender } = await render(
    <MigrationProvider>
      <Keeper />
      {pickerShown && <Probe />}
    </MigrationProvider>
  )
  await act(async () => {
    migration.openSource({
      provider,
      auth: { accessToken: 'synthetic', scopes: [], expiresAt: 1 }
    })
  })
  let walk: Promise<void> = Promise.resolve()
  await act(async () => {
    walk = selection.selectFolder(folder('Photos', '/Photos'))
  })
  pickerShown = false
  await act(async () => {
    await rerender(
      <MigrationProvider>
        <Keeper />
      </MigrationProvider>
    )
  })
  await act(async () => {
    answer()
    await walk
  })
  expect(keeper).toEqual([])
})

it('stops announcing what a folder left out once that folder is removed', async () => {
  const refused =
    '"a/b.jpeg" was skipped: its name cannot be used in a destination path.'
  await mount(
    drive(
      {
        root: [folder('Shared', '/Shared')],
        Shared: [file('a', '/Shared/a', 'Shared')]
      },
      (folderId) => (folderId === 'Shared' ? refused : undefined)
    )
  )
  const shared = folder('Shared', '/Shared')
  await act(async () => {
    await selection.selectFolder(shared)
  })
  expect(selection.skipped).toEqual([refused])

  // The note describes a walk of that folder. Removing the folder removes its files,
  // so it no longer describes what is on screen.
  await act(async () => {
    selection.removeFolder(shared)
  })
  expect(selection.skipped).toEqual([])

  await act(async () => {
    await selection.selectFolder(shared)
  })
  expect(selection.skipped).toEqual([refused])
  await act(async () => {
    selection.clear()
  })
  expect(selection.skipped).toEqual([])
})
