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

vi.mock('@/lib/review-inventory', async (importOriginal) => ({
  ...(await importOriginal<typeof reviewInventory>()),
  // A destination that never answers: the screen holds its checking answer for as
  // long as the round trip takes.
  inspectReviewDestination: () => new Promise(() => {})
}))

/**
 * The checking answer is an input to memos that walk the plan. A fresh one per
 * render re-walks every item for the length of the destination round trip, so the
 * hook has to hand back the same answer while the read is unanswered.
 */
const writer = { name: 'a writer' } as unknown as SiaStorageWriter
const plan = { id: 'plan', items: [] } as unknown as ByteTransferPlan

function Probe({ seen }: { seen: Inventory[] }) {
  const inventory = useDestinationInventory({
    plan,
    writer,
    ready: true,
    version: 0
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
