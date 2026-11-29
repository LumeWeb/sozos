import { describe, expect, it } from 'vitest'
import { buttonVariants } from '@/components/ui/button'

/**
 * The base button is shadcn's, so its defaults are its contract: a call site that
 * says nothing gets the primary action at the inline size. This build spent a
 * while with `plain` and `icon` as the defaults, which silently turned every
 * omission into an outline button 40px wide and 40px tall: the welcome screen's
 * main action lost its fill, and card-shaped rows built from a `Button` lost
 * their height to `size-10`.
 */
describe('the base button', () => {
  it('defaults to the primary action rather than a quiet one', () => {
    const classes = buttonVariants()
    expect(classes).toContain('bg-primary')
    expect(classes).toContain('text-primary-foreground')
  })

  it('defaults to a size that does not lock a caller-imposed layout', () => {
    const classes = buttonVariants()
    expect(classes).not.toMatch(/(^|\s)size-\d+(\s|$)/)
    expect(classes).not.toMatch(/(^|\s)h-\[46px\](\s|$)/)
  })

  it('keeps a borderless ghost for icon-only controls', () => {
    const ghost = buttonVariants({ variant: 'ghost' })
    expect(ghost).toContain('border-transparent')
    expect(ghost).not.toContain('border-line-strong')
  })

  it('still offers the sizes this app calls by name', () => {
    expect(buttonVariants({ size: 'app' })).toContain('h-11.5')
    expect(buttonVariants({ size: 'sm' })).toContain('min-h-10')
    expect(buttonVariants({ size: 'icon' })).toContain('size-8')
  })
})
