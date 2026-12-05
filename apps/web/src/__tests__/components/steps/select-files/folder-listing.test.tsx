import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
import { expect, it, vi } from 'vitest'
import type { CloudProvider } from '@sozos/cloud'
import type { ResourceEntry } from '@sozos/contracts'
import {
  useFolderListing,
  type FolderListing
} from '@/components/steps/select-files/use-folder-listing'
import { render } from 'vitest-browser-react'

/**
 * What a drive's folders answer, and what a different drive answers after it.
 *
 * The listing is a cache keyed by folder id, so switching drives is the one press
 * that has to empty it: an id from the previous drive names a different folder.
 */

let listing: FolderListing

function Probe({ provider }: { provider: CloudProvider }) {
  listing = useFolderListing(provider, true)
  return (
    <p data-slot="root">{JSON.stringify(listing.items.get('root') ?? [])}</p>
  )
}

function drive(entry: ResourceEntry): CloudProvider {
  return {
    name: 'synthetic',
    listFolder: () =>
      (async function* () {
        yield entry
      })()
  } as unknown as CloudProvider
}

const folder = (id: string): ResourceEntry => ({
  id,
  name: id,
  path: `/${id}`,
  parentId: 'root',
  childCount: 0
})

it('reads the new drive’s root after a switch', async () => {
  const { container, rerender } = await render(
    <Probe provider={drive(folder('fromFirst'))} />
  )
  await expect
    .poll(() => container.querySelector('[data-slot="root"]')?.textContent)
    .toContain('fromFirst')
  // The first drive's root is cached under the same id, so a listing that was not
  // emptied would answer for the drive nobody is looking at — or, with the state
  // cleared and the cache left alone, answer nothing at all and wait forever.
  await rerender(<Probe provider={drive(folder('fromSecond'))} />)
  await expect
    .poll(() => container.querySelector('[data-slot="root"]')?.textContent)
    .toContain('fromSecond')
})

it('says a folder could not be listed instead of only closing it', async () => {
  const logs = createLogRecorder()
  configureSync({
    sinks: { recorder: logs.sink },
    loggers: [
      { category: ['logtape', 'meta'], sinks: [] },
      { category: ['sozos'], lowestLevel: 'warning', sinks: ['recorder'] }
    ]
  })
  const refusing = {
    name: 'synthetic',
    listFolder: () =>
      // A generator that yields nothing and fails first: the drive refused the
      // folder before the first entry arrived.
      (async function* () {
        await Promise.reject(new Error('Drive list is incomplete'))
        yield* []
      })()
  } as unknown as CloudProvider

  render(<Probe provider={refusing} />)

  await vi.waitFor(() =>
    logs.assertLogged({
      category: 'sozos.app.ui',
      level: 'warning',
      message: /could not be listed: "Drive list is incomplete"/,
      properties: { path: '/', message: 'Drive list is incomplete' }
    })
  )
  expect(listing.rootError).toBe(true)
  resetSync()
})

it('shows the rest of a folder when the drive could not hand over one entry', async () => {
  // A drive reporting an entry it cannot place used to fail the whole listing, which
  // reads on screen as a drive with nothing in it.
  const message =
    '"a/b.jpeg" was skipped: its name cannot be used in a destination path.'
  const partial = {
    name: 'synthetic',
    listFolder: (
      _folderId: string,
      _directory: string,
      onUnsupported?: (text: string) => void
    ) =>
      (async function* () {
        onUnsupported?.(message)
        yield folder('photo')
      })()
  } as unknown as CloudProvider

  const { container } = await render(<Probe provider={partial} />)

  await expect
    .poll(() => container.querySelector('[data-slot="root"]')?.textContent)
    .toContain('photo')
  expect(listing.rootError).toBe(false)
  expect(listing.skipped).toEqual([message])
})
