import { Progress as ProgressPrimitive } from '@base-ui/react/progress'

import { cn } from '@/lib/utils'

/**
 * One bar, and the only one the app draws.
 *
 * The root is as wide as the box it is given, because a bar is a picture of one
 * span and a bar that shrink-wraps is a picture of nothing: inside a row that
 * centres it, an auto-width root measures zero, and the track's `w-full` then
 * resolves against zero. A call site sizes the region; the bar fills it.
 *
 * It exists because a copy has two measures that look nothing alike: a
 * file's own read, which is a thin hint inside a row, and the screen's own
 * count of confirmed files, which is a measure someone reads at the top of the
 * card. Two sizes, one component, so both come from the same primitive and both
 * announce `role="progressbar"` with the number they draw.
 *
 * A label or value part would show the number as text inside the bar. No call
 * site does that yet, and a shape with no call site goes unchecked.
 */
const sizes = {
  /** Inside a file's row: a hint of movement. */
  row: 'h-1',
  /** The screen's own measure: thick enough to read without hunting for it. */
  page: 'h-2.5'
}

type Size = keyof typeof sizes

function ProgressTrack({
  className,
  size = 'row',
  ...props
}: ProgressPrimitive.Track.Props & { size?: Size }) {
  return (
    <ProgressPrimitive.Track
      data-slot="progress-track"
      className={cn(
        'relative flex w-full items-center overflow-x-hidden rounded-full bg-panel-sunken',
        sizes[size],
        className
      )}
      {...props}
    />
  )
}

function ProgressIndicator({
  className,
  ...props
}: ProgressPrimitive.Indicator.Props) {
  return (
    <ProgressPrimitive.Indicator
      data-slot="progress-indicator"
      className={cn(
        'h-full bg-primary transition-all motion-reduce:transition-none',
        className
      )}
      {...props}
    />
  )
}

function Progress({
  className,
  children,
  value,
  size = 'row',
  ...props
}: ProgressPrimitive.Root.Props & { size?: Size }) {
  return (
    <ProgressPrimitive.Root
      value={value}
      data-slot="progress"
      className={cn('flex w-full flex-wrap gap-3', className)}
      {...props}
    >
      {children}
      <ProgressTrack size={size}>
        <ProgressIndicator />
      </ProgressTrack>
    </ProgressPrimitive.Root>
  )
}

export { Progress, ProgressIndicator, ProgressTrack }
