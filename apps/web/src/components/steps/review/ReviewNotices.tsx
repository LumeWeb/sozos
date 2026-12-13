import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { InventoryState } from '@/lib/review-inventory'
import type { Inventory } from './use-destination-inventory'

/**
 * Why the review cannot be started yet.
 *
 * Preparation and the destination read say what they are doing in the activity
 * line above the footer; what is left here is the two failures, because a
 * reason not to start has to stay on the screen while the person reads it.
 */
export function ReviewNotices({
  bindingError,
  inventory,
  onRetry,
  onPrepare
}: {
  bindingError: string | null
  inventory: Inventory
  /** Asks the destination for another check of what it already holds. */
  onRetry: () => void
  /** Asks for the review to be prepared again, from the same selection. */
  onPrepare: () => void
}) {
  return (
    <>
      {bindingError && (
        <Alert variant="note" role="alert">
          <p>Review couldn’t be prepared: {bindingError}</p>
          <Button variant="outline" size="sm" onClick={onPrepare}>
            Try again
          </Button>
        </Alert>
      )}
      {inventory.state === InventoryState.Error && (
        <Alert variant="note" role="alert">
          <p>
            Sozos couldn’t check files already in the destination:{' '}
            {inventory.error}. Nothing will be imported until this check works.
          </p>
          <Button variant="outline" size="sm" onClick={onRetry}>
            Check again
          </Button>
        </Alert>
      )}
    </>
  )
}
