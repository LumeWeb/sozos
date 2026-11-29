import { expect, it } from 'vitest'
import { InventoryState } from '@/lib/review-inventory'
import { loadActivity } from '@/components/steps/review/review-load'
import type { Inventory } from '@/components/steps/review/use-destination-inventory'

const idle: Inventory = { state: InventoryState.Idle, matches: [] }
const checking: Inventory = { state: InventoryState.Checking, matches: [] }
const ready: Inventory = { state: InventoryState.Ready, matches: [] }

const preparing = (files: number) => ({
  title: 'Preparing your review',
  detail: `Checking ${files === 1 ? '1 selected file' : `${files} selected files`} and connected accounts.`
})
const readingDestination = {
  title: 'Checking Sia for existing files',
  detail: 'Comparing your selected locations with the destination.'
}

for (const [label, awaited, files, inventory, answer] of [
  ['reading the plan and accounts', true, 1, idle, preparing(1)],
  ['reading the plan and accounts for many files', true, 3, idle, preparing(3)],
  ['reading the destination', false, 1, checking, readingDestination],
  [
    'reading the plan while the destination is read',
    true,
    1,
    checking,
    preparing(1)
  ],
  ['done reading', false, 1, ready, null],
  ['not yet started', false, 1, idle, null]
] as const)
  it(`says what it is doing when ${label}`, () => {
    expect(loadActivity(awaited, files, inventory)).toEqual(answer)
  })
