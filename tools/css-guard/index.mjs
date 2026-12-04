/**
 * The stylesheet's own rules, checked where a rule is enforced: the lint task.
 *
 * `apps/web/src/index.css` is the theme and the artwork, nothing else. A class there
 * styles anything on the page, cannot be found by grepping the markup, and outlives
 * the component that needed it — so a rule outside the artwork allowlist is a
 * component's look that escaped. The palette, the corner ladder and the braces are
 * checked here for the same reason: each breaks silently, and only at paint time.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const css = readFileSync(join(here, '../../apps/web/src/index.css'), 'utf8')
const artwork = JSON.parse(
  readFileSync(join(here, 'artwork-classes.json'), 'utf8')
)

const withoutComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '')

/** Everything before a `{`, one entry per rule; at-rule wrappers are not selectors. */
function selectors(source) {
  return withoutComments(source)
    .replace(/@(media|supports|layer)[^{]*\{/g, '')
    .split('}')
    .map((chunk) => chunk.split('{')[0]?.trim() ?? '')
    .filter((entry) => entry.length > 0)
    .flatMap((entry) => entry.split(',').map((part) => part.trim()))
    .filter((entry) => entry.length > 0 && !entry.startsWith('@'))
}

const classNamesIn = (selector) =>
  [...selector.matchAll(/\.([a-zA-Z][a-zA-Z0-9_-]*)/g)].map((match) => match[1])

const failures = []

// A class rule is art or a theme root, and the allowlist says which and why. A
// descendant of an allowlisted root travels with that root: the folder inside the
// illustration is part of the illustration.
const offenders = selectors(css)
  .map((selector) => ({ selector, names: classNamesIn(selector) }))
  .filter(({ names }) => names.length > 0 && !(names[0] in artwork))
  .map(({ selector }) => selector)
if (offenders.length)
  failures.push(
    `These rules belong in the markup as utilities:\n${offenders.join('\n')}`
  )

// The allowlist is checked the other way too: an entry nothing selects is an
// exemption whose reason has gone stale.
const present = new Set(selectors(css).flatMap(classNamesIn))
const stale = Object.keys(artwork).filter((name) => !present.has(name))
if (stale.length)
  failures.push(
    `Remove these from tools/css-guard/artwork-classes.json: nothing selects them any more:\n${stale.join('\n')}`
  )

// A class rule wearing a state attribute is a component's look owned by the
// stylesheet again, and the class guard cannot see it. A reduced-motion opt-out is
// the one place an attribute selector belongs here.
const withoutMotionOptOuts = withoutComments(css).replace(
  /@media \(prefers-reduced-motion: reduce\) \{[^{}]*\{[^{}]*\}[^{}]*\}/g,
  ''
)
const stateful = selectors(withoutMotionOptOuts).filter((selector) =>
  /\[data-|\[aria-/.test(selector)
)
if (stateful.length)
  failures.push(
    `This stylesheet must not style a component by its state:\n${stateful.join('\n')}`
  )

// A role renamed in one palette block and not the other still parses and still
// resolves, to the other theme's value: a shadow that is the light one in the dark
// palette is what you do not see.
function roles(selector) {
  const start = withoutComments(css).indexOf(`${selector} {`)
  if (start < 0) return []
  const body = withoutComments(css).slice(start)
  const block = body.slice(0, body.indexOf('\n}'))
  return [...block.matchAll(/^\s+(--[a-z0-9-]+):/gm)].map((match) => match[1])
}
const light = roles(':root')
if (light.length < 40)
  failures.push(
    `The light palette declares ${light.length} roles; that block is not the palette any more.`
  )
const dark = new Set(roles('.dark'))
const missingFromDark = light.filter((name) => !dark.has(name))
if (missingFromDark.length)
  failures.push(
    `The dark palette does not restate these light roles:\n${missingFromDark.join('\n')}`
  )

// Tailwind ships --radius-xs..xl as 2/4/6/8/12px; this app's corners are declared
// under the same names so an unedited shadcn component lands on them. Nothing else
// in the build notices them moving.
const corners = Object.fromEntries(
  [
    ...withoutComments(css).matchAll(/--radius-(xs|sm|md|lg|xl):\s*([^;]+);/g)
  ].map((match) => [match[1], match[2].trim()])
)
const ladder = { xs: '4px', sm: '6px', md: '9px', lg: '13px', xl: '19px' }
for (const [name, value] of Object.entries(ladder))
  if (corners[name] !== value)
    failures.push(
      `--radius-${name} is ${corners[name] ?? 'undeclared'}; the corner ladder is ${value}.`
    )

// A half-removed rule breaks the build only at the end, where the error names a
// line nobody edited.
let depth = 0
for (const character of withoutComments(css)) {
  if (character === '{') depth += 1
  else if (character === '}') depth -= 1
  if (depth < 0) break
}
if (depth !== 0) failures.push(`index.css has ${depth} unclosed blocks.`)

if (failures.length) {
  process.stderr.write(
    `${failures.map((failure) => `\n${failure}`).join('\n')}\n`
  )
  process.exit(1)
}
