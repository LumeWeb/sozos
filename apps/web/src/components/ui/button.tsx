import { Button as ButtonPrimitive } from '@base-ui/react/button'
import type { Ref } from 'react'
import { FOCUS_RING_CLASS } from '@/components/ui/focus-ring'
import { cn } from '@/lib/utils'

/**
 * One button, and it is shadcn's: `default` is the primary action and `default`
 * is the inline size, exactly as the upstream component defines them. Variants
 * beyond that arrive with their first call site.
 *
 * A call site that names no variant takes these defaults, so changing them restyles
 * every call site that said nothing. As `plain` and `icon`, the welcome screen's main
 * action became an outline button 40px square, and rows built from a `Button` lost
 * their height to `size-10` and cropped a 42px avatar.
 */
const base = `group/button inline-flex shrink-0 items-center justify-center rounded-control border bg-clip-padding text-body font-bold transition-colors select-none disabled:pointer-events-none disabled:opacity-55 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 ${FOCUS_RING_CLASS}`

const variants = {
  default:
    'border-transparent bg-primary text-primary-foreground hover:bg-brand-hover',
  ghost: 'border-transparent bg-transparent text-foreground hover:bg-muted',
  plain:
    'border-line-strong bg-transparent text-ink-medium hover:text-ink-strong',
  soft: 'border-line-strong bg-panel-sunken text-accent-ink hover:text-accent-ink-strong',
  outline: 'border-border bg-background text-foreground hover:bg-muted'
}

/**
 * The button's own look, for the one thing that must be a link: a navigation
 * that reads as the page's next action still has to be an anchor, or a middle
 * click and a copied address stop working.
 */
const sizes = {
  default: 'h-9 gap-1.5 px-4 py-2',
  icon: 'size-8',
  // The registry's icon scale, at the registry's own numbers. A vendored
  // component closes a dialog with `size="icon-sm"`; the name is the contract
  // even where this app sets the close button from the footer.
  'icon-xs': 'size-6',
  'icon-sm': 'size-7',
  'icon-lg': 'size-9',
  // The page-level size: tall, roomy, and allowed to wrap, because its labels
  // are sentences.
  app: 'h-11.5 gap-1.75 rounded-control px-5 py-3.5 whitespace-normal',
  // The action inside a setup card's row. The card sets its own rhythm, so this
  // is that rhythm as a size.
  sm: 'min-h-10 gap-1.75 rounded-control px-3.5 py-2.25 text-xs whitespace-normal'
}

type Variant = keyof typeof variants
type Size = keyof typeof sizes

export function buttonVariants({
  variant = 'default',
  size = 'default',
  className
}: {
  variant?: Variant | undefined
  size?: Size | undefined
  className?: string | undefined
} = {}): string {
  return cn(base, variants[variant], sizes[size], className)
}

/**
 * The element a call site holds, typed as a prop. A function component receives
 * `ref` among its props, so a call site can attach one without a wrapper.
 */
type ButtonProps = ButtonPrimitive.Props & {
  variant?: Variant
  size?: Size
  className?: string
  ref?: Ref<HTMLElement>
}

export function Button({
  className,
  variant,
  size,
  ref,
  ...props
}: ButtonProps) {
  return (
    <ButtonPrimitive
      ref={ref}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={buttonVariants({ variant, size, className })}
      {...props}
    />
  )
}
