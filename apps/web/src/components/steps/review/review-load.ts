import { plural } from '@/lib/many'
import { InventoryState } from '@/lib/review-inventory'
import type { ChoiceActivity } from './review-choices'
import type { Inventory } from './use-destination-inventory'

/**
 * What the review says while it is reading its own answers.
 *
 * Two reads happen before the screen can ask anything: the plan and the accounts,
 * then the destination. Each is a round trip, and a screen with no line on it is
 * indistinguishable from one that has stopped, so each says which read it is in
 * the same line a press uses. Preparation owns the line while it runs, because
 * the destination read cannot start until it has a plan to read against.
 */
export function loadActivity(
  checking: boolean,
  fileCount: number,
  inventory: Inventory
): ChoiceActivity | null {
  if (checking)
    return {
      title: 'Preparing your review',
      detail: `Checking ${plural(fileCount, 'selected file', 'selected files')} and connected accounts.`
    }
  if (inventory.state === InventoryState.Checking)
    return {
      title: 'Checking Sia for existing files',
      detail: 'Comparing your selected locations with the destination.'
    }
  return null
}
