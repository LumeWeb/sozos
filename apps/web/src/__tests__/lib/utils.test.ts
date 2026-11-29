import { describe, expect, it } from 'vitest'
import { cn } from '@/lib/utils'

/**
 * `cn` is where a component's classes meet its call site's, and `tailwind-merge`
 * decides which of two conflicting classes survives. It knows Tailwind's own
 * names; a name this theme invented has to be taught to it, or the guess is made
 * from the suffix: `text-body` looks like a colour, `font-bold` like a family,
 * and the class it decides against is dropped from the list: rendered, but not
 * styled, with nothing to see in the markup.
 */
describe('cn keeps a theme size and a colour apart', () => {
  it('keeps a size next to an ink', () => {
    expect(cn('text-body', 'text-ink-muted')).toBe('text-body text-ink-muted')
  })

  it('keeps every size name distinct from every ink', () => {
    for (const size of [
      'text-state',
      'text-caption',
      'text-body',
      'text-sm',
      'text-title',
      'text-title-lg',
      'text-display',
      'text-mark',
      'text-wordmark',
      'text-subtitle',
      'text-page-title'
    ])
      expect(cn(size, 'text-ink-faint')).toBe(`${size} text-ink-faint`)
  })

  it('still lets a later size win, because two sizes are one property', () => {
    expect(cn('text-body', 'text-caption')).toBe('text-caption')
  })

  it('keeps a weight next to a family', () => {
    for (const weight of [
      'font-mild',
      'font-semibold',
      'font-bold',
      'font-bold',
      'font-mark'
    ])
      expect(cn('font-sans', weight, 'tracking-title')).toBe(
        `font-sans ${weight} tracking-title`
      )
    expect(cn('font-bold', 'font-normal')).toBe('font-normal')
  })

  it('treats a theme leading, tracking, radius, shadow and width as one group', () => {
    expect(cn('leading-body', 'leading-copy')).toBe('leading-copy')
    expect(cn('leading-body', 'text-body')).toBe('leading-body text-body')
    expect(cn('tracking-title', 'tracking-kicker')).toBe('tracking-kicker')
    expect(cn('rounded-control', 'rounded-lg')).toBe('rounded-lg')
    expect(cn('shadow-panel', 'shadow-selected')).toBe('shadow-selected')
    expect(cn('max-w-wide', 'max-w-narrow')).toBe('max-w-narrow')
  })

  it('does not let a shadow be mistaken for a shadow colour', () => {
    expect(cn('shadow-panel', 'shadow-warn-ink')).toBe(
      'shadow-panel shadow-warn-ink'
    )
  })
})
