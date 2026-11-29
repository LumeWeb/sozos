import { Loader2 } from 'lucide-react'
import type { ChoiceActivity } from './review-choices'

/**
 * What the review is doing, said while it is doing it.
 *
 * A press that saves a choice or starts an import is a round trip, and a
 * disabled button with no sentence is indistinguishable from an app that has
 * stopped. The line sits between the scrolling body and the footer, so it is
 * visible whatever part of a long review the person has scrolled to.
 */
export function ReviewActivity({
  activity
}: {
  activity: ChoiceActivity | null
}) {
  if (!activity) return null
  return (
    <p
      role="status"
      data-slot="review-activity"
      className="flex items-center gap-2 text-xs text-ink-muted"
    >
      <Loader2
        className="size-3.5 flex-none animate-spin motion-reduce:animate-none"
        aria-hidden="true"
      />
      <span>
        <b className="font-semibold text-ink-strong">{activity.title}.</b>{' '}
        {activity.detail}
      </span>
    </p>
  )
}
