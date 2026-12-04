import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import type { SiaStorageWriter } from '@sozos/sia-storage'
import {
  accountOf,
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

it('keeps the answer it holds while the next read is failing', async () => {
  // The gate is the answer. Dropping it because a second read failed admits the
  // very run the first read refused.
  const account = vi
    .fn()
    .mockResolvedValueOnce({ limitBytes: 20, pinnedBytes: 5, freeBytes: 15 })
    .mockRejectedValueOnce(new Error('the indexer did not answer'))
  const readable = { account } as unknown as SiaStorageWriter
  const seen: DestinationSpace[] = []
  const view = await render(<Probe writer={readable} seen={seen} version={0} />)
  await vi.waitFor(() =>
    expect(seen[seen.length - 1]).toEqual({
      state: 'ready',
      account: { limitBytes: 20, pinnedBytes: 5, freeBytes: 15 }
    })
  )
  await view.rerender(<Probe writer={readable} seen={seen} version={1} />)
  await vi.waitFor(() => expect(seen[seen.length - 1]!.state).toBe('failed'))
  // The failed read kept the last figures rather than retracting them.
  expect(accountOf(seen[seen.length - 1]!)).toEqual({
    limitBytes: 20,
    pinnedBytes: 5,
    freeBytes: 15
  })
})

it('holds one "checking" answer, not a copy per read', async () => {
  // A read that has not answered yet is still one answer. Publishing a fresh one
  // per run is a state change per render, which is the loop that ends in a dead
  // page.
  const pending = { account: () => new Promise(() => {}) }
  const seen: DestinationSpace[] = []
  const view = await render(
    <Probe writer={pending as unknown as SiaStorageWriter} seen={seen} />
  )
  await view.rerender(
    <Probe writer={{ ...pending } as unknown as SiaStorageWriter} seen={seen} />
  )
  await view.rerender(
    <Probe writer={{ ...pending } as unknown as SiaStorageWriter} seen={seen} />
  )
  const checking = seen.filter((space) => space.state === 'checking')
  expect(checking.length).toBeGreaterThan(1)
  expect(new Set(checking).size).toBe(1)
})

it('does not lend one session the figures another session answered', async () => {
  // The screen reads a new session, and that read fails. The capacity the previous
  // session reported is not a fallback: a figure belongs to the session it came from,
  // and a run sized against it would be sized against another drive.
  const account = vi.fn(async () => ({
    limitBytes: 20,
    pinnedBytes: 5,
    freeBytes: 15
  }))
  const readable = { account } as unknown as SiaStorageWriter
  const unreadable = {
    account: vi.fn(() =>
      Promise.reject(new Error('the indexer did not answer'))
    )
  } as unknown as SiaStorageWriter
  const seen: DestinationSpace[] = []
  const view = await render(<Probe writer={readable} seen={seen} />)
  await vi.waitFor(() =>
    expect(accountOf(seen[seen.length - 1]!)).not.toBeNull()
  )
  await view.rerender(<Probe writer={unreadable} seen={seen} />)
  await vi.waitFor(() => expect(seen[seen.length - 1]!.state).toBe('failed'))
  expect(accountOf(seen[seen.length - 1]!)).toBeNull()
})
