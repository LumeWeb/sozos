import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import type { ByteTransferPlan } from '@sozos/contracts'
import type { SiaStorageWriter } from '@sozos/sia-storage'
import type * as reviewInventory from '@/lib/review-inventory'
import { InventoryState } from '@/lib/review-inventory'
import {
  useDestinationInventory,
  type Inventory
} from '@/components/steps/review/use-destination-inventory'

const answers = vi.hoisted(() => ({
  queue: [] as (() => Promise<unknown>)[],
  next() {
    return this.queue.shift()?.() ?? new Promise(() => {})
  }
}))

vi.mock('@/lib/review-inventory', async (importOriginal) => ({
  ...(await importOriginal<typeof reviewInventory>()),
  inspectReviewDestination: () => answers.next()
}))

/**
 * The checking answer is an input to memos that walk the plan. A fresh one per
 * render re-walks every item for the length of the destination round trip, so the
 * hook has to hand back the same answer while the read is unanswered.
 */
const writer = { name: 'a writer' } as unknown as SiaStorageWriter
const plan = { id: 'plan', items: [] } as unknown as ByteTransferPlan

function Probe({
  seen,
  writer: current = writer,
  version = 0
}: {
  seen: Inventory[]
  writer?: SiaStorageWriter
  version?: number
}) {
  const inventory = useDestinationInventory({
    plan,
    writer: current,
    ready: true,
    version
  })
  seen.push(inventory)
  return null
}

it('holds one checking answer, not a copy per render', async () => {
  const seen: Inventory[] = []
  const view = await render(<Probe seen={seen} />)
  await view.rerender(<Probe seen={seen} />)
  await view.rerender(<Probe seen={seen} />)
  const checking = seen.filter(
    (inventory) => inventory.state === InventoryState.Checking
  )
  expect(checking.length).toBeGreaterThan(1)
  expect(new Set(checking).size).toBe(1)
})

it("does not report another drive's files as already there", async () => {
  // The rows are file paths the destination answered. A new session is a drive that
  // has answered nothing, and its rows must not inherit "already there" from the
  // drive before it.
  answers.queue.push(() =>
    Promise.resolve({
      planId: 'plan',
      matches: [{ path: '/a', id: 'a' }]
    })
  )
  const seen: Inventory[] = []
  const view = await render(<Probe seen={seen} />)
  await vi.waitFor(() => expect(seen[seen.length - 1]!.matches).toHaveLength(1))
  await view.rerender(
    <Probe seen={seen} writer={{ ...writer } as unknown as SiaStorageWriter} />
  )
  const checking = seen[seen.length - 1]!
  expect(checking.state).toBe(InventoryState.Checking)
  expect(checking.matches).toEqual([])
})
