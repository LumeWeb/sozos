import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import type { SiaStorageWriter } from '@sozos/sia-storage'
import {
  useDestinationAccount,
  type DestinationSpace
} from '@/components/steps/review/use-destination-account'

/**
 * A reader that publishes a fresh answer where the answer did not change is a
 * screen that sets state on every render, and a browser closes a page that spends
 * its memory doing so.
 */
const writer = { name: 'a writer' } as unknown as SiaStorageWriter

function Probe({
  writer: current,
  seen,
  version = 0
}: {
  writer: SiaStorageWriter
  seen: DestinationSpace[]
  version?: number
}) {
  seen.push(useDestinationAccount(current, version))
  return null
}

it('reads the account again when the review asks for another reading', async () => {
  // A person who freed the space the refusal named cannot be told to remount the
  // review: the press that asks the destination for another check asks this too.
  const account = vi.fn(async () => ({
    limitBytes: 20,
    pinnedBytes: 5,
    freeBytes: 15
  }))
  const readable = { account } as unknown as SiaStorageWriter
  const seen: DestinationSpace[] = []
  const view = await render(<Probe writer={readable} seen={seen} version={0} />)
  await vi.waitFor(() => expect(account).toHaveBeenCalledTimes(1))
  await view.rerender(<Probe writer={readable} seen={seen} version={1} />)
  await vi.waitFor(() => expect(account).toHaveBeenCalledTimes(2))
})

it('answers the same state with the same answer, not a copy of it', async () => {
  const seen: DestinationSpace[] = []
  const view = await render(<Probe writer={writer} seen={seen} />)
  const first = seen[seen.length - 1]!
  // The writer arrives as a new object for the same session, as a hook's value does
  // when its component re-renders.
  await view.rerender(
    <Probe writer={{ ...writer } as unknown as SiaStorageWriter} seen={seen} />
  )
  expect(seen[seen.length - 1]).toBe(first)
})
