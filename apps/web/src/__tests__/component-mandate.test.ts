// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Every control a person clicks, types into, checks or reads as a status comes
 * from a vendored shadcn component (which is built on Base UI), or from a new
 * one vendored when the primitive is first needed.
 *
 * A raw `<button className="…">` sets its own focus
 * ring, disabled state, keyboard behaviour and colour, so the same control
 * behaves differently in two places and neither is the place to fix it. The
 * prototype drifted to six of them across four files because nothing objected and
 * each one looked locally reasonable.
 *
 * `components/ui/**` is exempt: that is where a primitive is allowed to wrap the
 * element it exists to own.
 */
const SRC = fileURLToPath(new URL('..', import.meta.url))

/**
 * Controls that must be a primitive. Anchors and `summary` are excluded: a link is
 * navigation, and a disclosure's native element is the accessible one.
 */
const FORBIDDEN = ['button', 'input', 'select', 'textarea', 'dialog']

/**
 * Files still allowed to own a raw control. It is empty and stays empty: a
 * screen that cannot use a primitive yet does not ship the raw control, so
 * there is nothing here to carry a removal note: an exemption is how a raw
 * `<button>` with its own look gets in, and this map is empty on purpose.
 */
const ALLOWED: Record<string, string> = {}

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return files(path)
    if (entry.name.endsWith('.stories.tsx') || entry.name.includes('.test.'))
      return []
    return /\.tsx$/.test(entry.name) ? [path] : []
  })
}

const components = join(SRC, 'components')
const relative = (path: string) => path.slice(SRC.length)
const insideUi = (path: string) => relative(path).startsWith('components/ui/')

describe('component mandate', () => {
  it('uses a primitive for every control outside components/ui', () => {
    const offenders: string[] = []
    const walked = files(components)
    // The walk has to reach the production tree: a slip in `SRC` leaves both
    // assertions below passing over an empty list.
    expect(walked.length).toBeGreaterThan(0)
    for (const file of walked) {
      if (insideUi(file)) continue
      const source = readFileSync(file, 'utf8')
      for (const name of FORBIDDEN) {
        const pattern = new RegExp(`<${name}(?=[\\s/>])`, 'g')
        for (const match of source.matchAll(pattern)) {
          const line = source.slice(0, match.index).split('\n').length
          offenders.push(`<${name}>  (${relative(file)}:${line})`)
        }
      }
      if (/role="(button|checkbox|dialog|combobox|tab)"/.test(source))
        offenders.push(`role= control  (${relative(file)})`)
    }

    const unexplained = offenders.filter(
      (offender) => !Object.hasOwn(ALLOWED, offender.split('  (')[0]!)
    )
    expect(
      unexplained,
      `Vendor a shadcn primitive (on Base UI) instead of owning the control:\n${unexplained.join('\n')}`
    ).toEqual([])
  })

  it('has no stale allowlist entries', () => {
    const present = new Set<string>()
    for (const file of files(components)) {
      if (insideUi(file)) continue
      const source = readFileSync(file, 'utf8')
      for (const name of FORBIDDEN)
        if (new RegExp(`<${name}(?=[\\s/>])`).test(source))
          present.add(`<${name}>`)
    }
    const stale = Object.keys(ALLOWED).filter((entry) => !present.has(entry))
    expect(
      stale,
      'Remove these from ALLOWED: nothing uses them any more'
    ).toEqual([])
  })
})
