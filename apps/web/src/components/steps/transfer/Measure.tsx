import type { ReactNode } from 'react'
import { CircleHelpIcon } from 'lucide-react'
import { FOCUS_RING_CLASS } from '@/components/ui/focus-ring'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from '@/components/ui/tooltip'

/**
 * The label-and-figure line above a measure.
 *
 * A run has three measures: files confirmed, the blocks those files are made
 * of, and the pieces a block is sent in. Each one is a strip of squares with no
 * name and no count until this line gives it both. The question mark
 * carries what the name cannot: what the squares stand for, and why the figure
 * moves the way it does. It is an explanation rather than a footnote, so it is
 * reachable from the keyboard and shows nothing the screen needs to work.
 */
export const measureLabel =
  'mt-5.25 flex items-baseline justify-between gap-3 text-xs leading-normal text-ink-medium [&_strong]:text-sm [&_strong]:leading-normal [&_strong]:tabular-nums [&_strong]:text-ink-strong'

export function Explanation({
  question,
  children
}: {
  /** What the question mark asks, for the people who cannot see it. */
  question: string
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        aria-label={question}
        className={`-m-1 inline-flex place-items-center rounded-full p-1 text-ink-faint hover:text-ink-strong ${FOCUS_RING_CLASS}`}
      >
        <CircleHelpIcon className="size-3.5" aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent>{children}</TooltipContent>
    </Tooltip>
  )
}

export function Measure({
  name,
  value,
  question,
  explanation
}: {
  name: string
  value: string
  question: string
  explanation: string
}) {
  return (
    <div className={measureLabel}>
      <span className="inline-flex items-baseline gap-1.5">
        {name}
        <Explanation question={question}>{explanation}</Explanation>
      </span>
      <strong>{value}</strong>
    </div>
  )
}
