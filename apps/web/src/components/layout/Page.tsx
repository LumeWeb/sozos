import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * The page frame every route sits in: one padding scale, one landmark.
 *
 * `data-slot="screen"` is the hook tests and capture helpers use to wait for a
 * finished screen, so it survives a restyle: it is an attribute, and the padding
 * is classes. One can change without the other.
 */
export function Page({ className, ...props }: React.ComponentProps<'section'>) {
  return (
    <section
      data-slot="screen"
      className={cn('px-6 pt-screen-top pb-20', className)}
      {...props}
    />
  )
}

/** A centred column inside a Page. */
export function PageColumn({
  width = 'medium',
  className,
  ...props
}: React.ComponentProps<'div'> & { width?: 'narrow' | 'medium' | 'wide' }) {
  return (
    <div
      className={cn(
        'mx-auto w-full',
        width === 'narrow' && 'max-w-narrow',
        width === 'medium' && 'max-w-medium',
        width === 'wide' && 'max-w-wide',
        className
      )}
      {...props}
    />
  )
}
