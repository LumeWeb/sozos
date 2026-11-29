import { Alert } from '@/components/ui/alert'

/**
 * The sentence saying why the start cannot go.
 *
 * It draws whatever the start's answer said and adds no clause of its own: the
 * disabled button above it and this note are one fact read twice, so a reason
 * that changed in one place cannot survive in the other. Each reason is a thing
 * to connect, review, or, when the device cannot hold a block, a place to stop.
 */
export function ReviewRefusal({ reason }: { reason: string }) {
  return (
    <Alert variant="note" role="status">
      <p data-slot="review-refusal">{reason}</p>
    </Alert>
  )
}
