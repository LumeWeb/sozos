import { expect, it } from 'vitest'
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
