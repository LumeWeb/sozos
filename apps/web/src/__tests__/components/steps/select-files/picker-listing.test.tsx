import { StrictMode } from 'react'
import { act } from '@/__tests__/test-utils/act'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import type { CloudProvider } from '@sozos/cloud'
import type {
  FileResource,
  FolderResource,
  ResourceEntry
} from '@sozos/contracts'
import { SelectFiles } from '@/components/steps/select-files/SelectFiles'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'

/**
 * What the picker reads, and what it says while it cannot read.
 *
 * The screen has to state three things before anyone can pick anything: a drive
 * still being listed, a drive that refused, and a drive with nothing importable
 * in it. On a first visit the files are already picked,
 * because the question this screen asks is what to leave out. That default arrives from the same walk "Select all files" runs, so
 * it must show the same count and the same checkmarks.
 */

/** A small reactive context: the screen writes the selection, the screen reads it. */
const store = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  return {
    sourceProvider: null as unknown,
    selectedFiles: [] as FileResource[],
    isResuming: false,
    version: 0,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setSelectedFiles(files: FileResource[]) {
      store.selectedFiles = files
      store.version++
      for (const listener of listeners) listener()
    }
  }
})

vi.mock('@/context', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useMigration: () => {
      useSyncExternalStore(store.subscribe, () => store.version)
      return {
        sourceProvider: store.sourceProvider,
        selectedFiles: store.selectedFiles,
        setSelectedFiles: store.setSelectedFiles,
        isResuming: store.isResuming,
        destinationWriter: null,
        engine: null,
        migrationPlan: null,
        setTransferPlan: () => {},
        prepareMigration: async () => {},
        startMigration: async () => {},
        finishReview: async () => {}
      }
    }
  }
})

const folder = (id: string, path: string): FolderResource => ({
  id,
  name: id,
  path,
  parentId: 'root'
})
const file = (id: string, path: string, parentId = 'root'): FileResource => ({
  id,
  name: id,
  path,
  size: 2_048 as FileResource['size'],
  modifiedTime: 1,
  mimeType: 'text/plain',
  parentId
})

function drive(
  listing: Record<string, ResourceEntry[]>,
  options: { fail?: string; skip?: string; results?: FileResource[] } = {}
) {
  return {
    name: 'synthetic',
    listFolder: (
      folderId: string,
      _directory: string,
      onUnsupported?: (message: string) => void
    ) => {
      if (options.fail) throw new Error(options.fail)
      return (async function* () {
        if (options.skip) onUnsupported?.(options.skip)
        yield* listing[folderId] ?? []
      })()
    },
    searchFiles: (query: string) =>
      (async function* () {
        yield* (options.results ?? []).filter((entry) =>
          entry.name.includes(query)
        )
      })()
  } as unknown as CloudProvider
}

async function mount(provider: CloudProvider) {
  store.sourceProvider = provider
  store.selectedFiles = []
  await render(
    <MemoryRouter>
      <SelectFiles />
    </MemoryRouter>
  )
}

afterEach(() => {
  store.sourceProvider = null
  store.selectedFiles = []
  store.isResuming = false
})

// StrictMode runs every effect twice on mount. The second run must not forget a
// listing that is still in flight: one visit is one request to the drive, and a
// drive that counts requests is the only way to see the difference.
it('asks the drive once for the first listing, even under StrictMode', async () => {
  const asked: string[] = []
  const counting = {
    name: 'synthetic',
    listFolder: (folderId: string) => {
      asked.push(folderId)
      return (async function* () {
        yield file('a', '/a')
      })()
    },
    searchFiles: () =>
      (async function* () {
        yield* []
      })()
  } as unknown as CloudProvider
  store.sourceProvider = counting
  store.selectedFiles = []
  await render(
    <StrictMode>
      <MemoryRouter>
        <SelectFiles />
      </MemoryRouter>
    </StrictMode>
  )
  await expect.element(page.getByText('1 item here')).toBeVisible()
  await vi.waitFor(() => expect(asked).toEqual(['root']))
})

it('is a report while the drive is being read, not a control pretending to wait', async () => {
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
  await expect
    .element(page.getByRole('status', { name: 'Selecting files for review' }))
    .toBeVisible()
  const card = document.querySelector('[data-slot="picker"]')
  expect(card).toBeTruthy()
  // Busy is announced, and it is shown: a list that takes clicks while a walk
  // is still deciding the selection offers a choice that will be overwritten.
  expect(card?.getAttribute('aria-busy')).toBe('true')
  expect(card?.className).toContain('pointer-events-none')
  expect(card?.className).toContain('opacity-45')
  await act(async () => {
    release()
  })
  await vi.waitFor(() => expect(card?.getAttribute('aria-busy')).toBe('false'))
  expect(card?.className).not.toContain('pointer-events-none')
  expect(card?.className).not.toContain('opacity-45')
})

it('lists the drive and picks what is importable on the first visit', async () => {
  await mount(
    drive({
      root: [file('a', '/a'), file('b', '/b'), folder('Photos', '/Photos')],
      Photos: []
    })
  )
  await expect.element(page.getByText('3 items here')).toBeVisible()
  await expect
    .element(page.getByRole('checkbox', { name: 'Select a' }))
    .toHaveAttribute('aria-checked', 'true')
  await expect
    .element(page.getByRole('status', { name: 'Selected file count' }))
    .toHaveTextContent('2 files selected')
})

it('opens a folder and lists one level deeper', async () => {
  await mount(
    drive({
      root: [folder('Photos', '/Photos')],
      Photos: [file('inner', '/Photos/inner', 'Photos')]
    })
  )
  await userEvent.click(await page.getByRole('button', { name: 'Open Photos' }))
  await expect
    .element(page.getByRole('checkbox', { name: 'Select inner' }))
    .toBeVisible()
})

it('says the drive could not be loaded, and offers another try', async () => {
  await mount(drive({}, { fail: 'drive is asleep' }))
  await expect.element(page.getByRole('alert')).toBeVisible()
  await expect
    .element(page.getByText('Couldn’t load your files.'))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Try again' }))
    .toBeVisible()
})

it('says a drive with nothing in it has nothing in it', async () => {
  await mount(drive({ root: [] }))
  await expect
    .element(page.getByText('No files or folders found in this drive.'))
    .toBeVisible()
})

it('searches by name and says where each match lives', async () => {
  await mount(
    drive(
      { root: [] },
      { results: [file('Report', '/Docs/Report'), file('Notes', '/Notes')] }
    )
  )
  await userEvent.type(
    await page.getByRole('textbox', {
      name: 'Search files across your drive'
    }),
    'Report'
  )
  await expect.element(page.getByText('Location: /Docs/Report')).toBeVisible()
  await expect
    .element(page.getByText('1 importable file found across this drive'))
    .toBeVisible()
  await expect
    .element(page.getByRole('checkbox', { name: 'Select Report' }))
    .toBeVisible()
})

it('reports Sia-bound totals only for the files that have a length', async () => {
  await mount(drive({ root: [file('a', '/a')] }))
  await expect
    .element(page.getByText(/2 KB · Review before copying/))
    .toBeVisible()
})

it('shows the walk in progress rather than an empty list', async () => {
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
  await expect
    .element(page.getByRole('status', { name: 'Selecting files for review' }))
    .toBeVisible()
  await act(async () => {
    release()
  })
  await expect
    .element(page.getByRole('status', { name: 'Selecting files for review' }))
    .not.toBeInTheDocument()
})

it('lists what it can and names the entry the drive could not hand over', async () => {
  const skipped =
    '"a/b.jpeg" was skipped: its name cannot be used in a destination path.'
  await mount(drive({ root: [file('a', '/a')] }, { skip: skipped }))
  // The rest of the drive is on screen, picked and counted.
  await expect.element(page.getByText('1 item here')).toBeVisible()
  // And the entry that is missing is named, with what to do about it.
  await expect.element(page.getByText('1 item was left out.')).toBeVisible()
  await expect.element(page.getByText(/"a\/b\.jpeg"/)).toBeVisible()
  await expect
    .element(page.getByText(/Rename it in your drive and reload this page/))
    .toBeVisible()
})

it('keeps the way out of a walk reachable while the list is inert', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let calls = 0
  const provider = {
    name: 'synthetic',
    listFolder: () =>
      (async function* () {
        calls += 1
        // The first listing paints the screen; every later one is the walk, and it
        // waits so the scan stays visible.
        if (calls > 1) await gate
        yield file('a', '/a')
      })()
  } as unknown as CloudProvider
  await mount(provider)
  await expect
    .element(page.getByRole('button', { name: 'Select all files' }))
    .toBeVisible()
  await userEvent.click(page.getByRole('button', { name: 'Select all files' }))
  const card = document.querySelector('[data-slot="picker"]')!
  const stop = page.getByRole('button', { name: 'Stop selecting' })
  await expect.element(stop).toBeVisible()
  // The card takes no clicks while it is inert, so the press that ends the walk
  // cannot live inside it: a control nobody can reach is not a way out.
  expect(card.contains(stop.element())).toBe(false)
  await userEvent.click(stop)
  await expect.element(page.getByText(/Selection stopped/)).toBeVisible()
  await act(async () => {
    release()
  })
})

it('offers the way out of a folder walk, which makes the list wait too', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let held = false
  const provider = {
    name: 'synthetic',
    listFolder: (folderId: string) =>
      (async function* () {
        if (held) await gate
        if (folderId === 'root') {
          yield folder('Photos', '/Photos')
          yield file('z', '/z')
          return
        }
        // Empty, so the first visit leaves the folder unselected and its row keeps
        // the press that starts a walk of it.
        return
      })()
  } as unknown as CloudProvider
  await mount(provider)
  // The first visit walks the drive by itself; wait for that to finish so the press
  // below is the only walk running.
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="selection-walk"]')).toBeNull()
  )
  held = true
  const row = page
    .getByRole('checkbox', { name: 'Select Photos folder' })
    .element()
    .closest('[data-slot="folder-row"]') as HTMLElement
  await userEvent.click(
    page
      .elementLocator(row)
      .getByRole('button', { name: 'Select all files in Photos' })
  )
  // A folder walk disables the same controls as a whole-drive walk, so the press
  // that ends it belongs beside the list rather than inside it.
  const stop = page.getByRole('button', { name: 'Stop selecting' })
  await expect.element(stop).toBeVisible()
  await userEvent.click(stop)
  await expect.element(page.getByText(/Selection stopped/)).toBeVisible()
  await act(async () => {
    release()
  })
})
