// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { ARTWORK_CLASSES } from '@/index-css-allowlist'

/**
 * The app is styled with utilities and shadcn primitives. `index.css` holds no
 * component's look: a class there can style anything on the page,
 * cannot be found by grepping the markup, and outlives the component that
 * needed it.
 *
 * A few rules cannot be utilities, and they are listed in the allowlist with the
 * reason. Anything else is a regression, and this test says so before it ships.
 */
const css = readFileSync(
  fileURLToPath(new URL('../index.css', import.meta.url)),
  'utf8'
)

const withoutComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '')

/** Everything before a `{`, one entry per rule; at-rule wrappers are not selectors. */
function selectors(source: string): string[] {
  return withoutComments(source)
    .replace(/@(media|supports|layer)[^{]*\{/g, '')
    .split('}')
    .map((chunk) => chunk.split('{')[0]?.trim() ?? '')
    .filter((entry) => entry.length > 0)
    .flatMap((entry) => entry.split(',').map((part) => part.trim()))
    .filter((entry) => entry.length > 0 && !entry.startsWith('@'))
}

const classNamesIn = (selector: string) =>
  [...selector.matchAll(/\.([a-zA-Z][a-zA-Z0-9_-]*)/g)].map(
    (match) => match[1]!
  )

describe('index.css', () => {
  it('has no class selector outside the artwork allowlist', () => {
    const offenders = selectors(css)
      .map((selector) => ({ selector, names: classNamesIn(selector) }))
      // A descendant of an allowlisted root travels with that root: the folder
      // inside the illustration is part of the illustration.
      .filter(
        ({ names }) => names.length > 0 && !ARTWORK_CLASSES.has(names[0]!)
      )
      .map(({ selector }) => selector)

    expect(
      offenders,
      `These rules belong in the markup as utilities:\n${offenders.join('\n')}`
    ).toEqual([])
  })

  it('still uses every allowlisted rule, so the list cannot rot', () => {
    const present = new Set(selectors(css).flatMap(classNamesIn))
    const missing = [...ARTWORK_CLASSES.keys()].filter(
      (name) => !present.has(name)
    )

    expect(
      missing,
      'Remove these from ARTWORK_CLASSES: nothing selects them any more'
    ).toEqual([])
  })

  it('styles no element by its state attributes, unless it is a motion opt-out', () => {
    // A class rule wearing a state attribute is a component's look owned by the
    // stylesheet again, and the class guard cannot see it. A reduced-motion
    // opt-out is the one place an attribute selector belongs here.
    const withoutMotionOptOuts = withoutComments(css).replace(
      /@media \(prefers-reduced-motion: reduce\) \{[^{}]*\{[^{}]*\}[^{}]*\}/g,
      ''
    )
    const offenders = selectors(withoutMotionOptOuts).filter((selector) =>
      /\[data-|\[aria-/.test(selector)
    )

    expect(
      offenders,
      `This stylesheet must not style a component by its state:\n${offenders.join('\n')}`
    ).toEqual([])
  })

  it('restates every light role in the dark palette', () => {
    // A role renamed in one block and not the other still parses and still
    // resolves, to the *other* theme's value. The dark panel shadow was the
    // light one for a release, and no screenshot
    // could tell, because a shadow is what you do not see.
    const names = (selector: string): string[] => {
      const start = withoutComments(css).indexOf(`${selector} {`)
      if (start < 0) return []
      const body = withoutComments(css).slice(start)
      const block = body.slice(0, body.indexOf('\n}'))
      return [...block.matchAll(/^\s+(--[a-z0-9-]+):/gm)].map((m) => m[1]!)
    }

    const light = names(':root')
    expect(light.length).toBeGreaterThan(40)
    expect(names('.dark').sort()).toEqual(expect.arrayContaining(light.sort()))
  })

  it('pins the corner ladder, which overrides stock under stock names', () => {
    // Tailwind ships --radius-xs..xl as 2/4/6/8/12px; this app's corners are
    // 4/6/9/13/19px, declared under the same names so an unedited shadcn
    // component lands on the app's corners. That only holds while the values are
    // exactly these, and nothing else in the build would notice them moving.
    const declared = new Map(
      [
        ...withoutComments(css).matchAll(
          /--radius-(xs|sm|md|lg|xl):\s*([^;]+);/g
        )
      ].map((m) => [m[1]!, m[2]!.trim()])
    )
    expect(Object.fromEntries(declared)).toEqual({
      xs: '4px',
      sm: '6px',
      md: '9px',
      lg: '13px',
      xl: '19px'
    })
  })

  it('balances its braces, because a half-removed rule breaks the build only at the end', () => {
    let depth = 0
    for (const character of withoutComments(css)) {
      if (character === '{') depth += 1
      else if (character === '}') depth -= 1
      if (depth < 0) break
    }

    expect(depth).toBe(0)
  })
})
