import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import type { CloudProvider } from '@sozos/cloud'
import type { FileResource } from '@sozos/contracts'
import {
  useFileSearch,
  type SearchResult
} from '@/components/steps/select-files/use-file-search'

/** A drive that finds one file and then stops answering. */
const found = (path: string): CloudProvider =>
  ({
    async *searchFiles() {
      yield { id: path, path, name: path, size: 1 } as unknown as FileResource
    }
  }) as unknown as CloudProvider

const silent = (): CloudProvider =>
  ({ searchFiles: () => new Promise(() => {}) }) as unknown as CloudProvider

function Probe({
  provider,
  seen
}: {
  provider: CloudProvider
  seen: (SearchResult | null)[]
}) {
  seen.push(useFileSearch(provider, 'ap'))
  return null
}

it('answers only for the drive that found the files', async () => {
  // A match from another drive is a row for a file this run cannot read: the answer
  // stops being the answer when the drive under it changes.
  const seen: (SearchResult | null)[] = []
  const view = await render(<Probe provider={found('/a')} seen={seen} />)
  await vi.waitFor(() => expect(seen[seen.length - 1]?.files).toHaveLength(1))
  await view.rerender(<Probe provider={silent()} seen={seen} />)
  expect(seen[seen.length - 1]).toBeNull()
})
