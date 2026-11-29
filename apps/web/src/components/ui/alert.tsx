import * as React from 'react'

import { cn } from '@/lib/utils'

/**
 * A note is an aside: one accent edge, muted ground, small type.
 *
 * Only the note shape is here. The instruction and warning palettes arrive with
 * the screens that block a run on them, because a variant with no call site is
 * a colour nobody has checked against anything.
 */
const variants = {
  note: 'block my-4.75 gap-0 rounded-note border-0 border-l-3 border-l-accent-line bg-muted px-4 py-3.25 text-xs leading-body text-ink-medium [&_p]:mb-2.5',
  // An instruction is a full hairline around the paragraph: it says what to do next.
  instruction:
    'block my-0 rounded-md border border-line-soft bg-panel-soft px-4 py-3.25 text-xs leading-body text-ink-medium [&_p]:m-0'
}

type Variant = keyof typeof variants

function Alert({
  className,
  variant = 'note',
  ...props
}: React.ComponentProps<'div'> & { variant?: Variant }) {
  return (
    <div
      data-slot="alert"
      role="alert"
      className={cn(variants[variant], className)}
      {...props}
    />
  )
}

function AlertTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        'font-medium [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground',
        className
      )}
      {...props}
    />
  )
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        '[&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground',
        className
      )}
      {...props}
    />
  )
}

export { Alert, AlertDescription, AlertTitle }
