// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Four rules the styling review would otherwise have to remember on every diff.
 *
 * They exist because each one is a *quiet* mistake: an arbitrary token path that
 * inherits a neighbour's colour, an important modifier that
 * wins an argument the component should have settled, and an inline style that
 * moves a value out of the theme where no one can find it.
 */
const SRC = fileURLToPath(new URL('..', import.meta.url))
const css = readFileSync(join(SRC, 'index.css'), 'utf8')

/** `--color-ink-faint: var(--ink-faint)`: the tokens that already have a name. */
function namedColours(source: string): Map<string, string> {
  const theme = source.slice(source.indexOf('@theme inline {'))
  const block = theme.slice(0, theme.indexOf('\n}\n') + 1)
  const named = new Map<string, string>()
  for (const match of block.matchAll(
    /--color-([\w-]+):\s*var\((--[\w-]+)\)/g
  )) {
    named.set(match[2]!, match[1]!)
  }
  return named
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    const isSource =
      (entry.name.endsWith('.tsx') || entry.name.endsWith('.ts')) &&
      !entry.name.includes('.test.')
    return isSource ? [path] : []
  })
}

const files = sourceFiles(SRC)
const relative = (path: string) => path.slice(SRC.length)

describe('styling rules', () => {
  // Every rule below reports offenders it found in a list. An empty walk or an
  // unparsed theme block leaves those lists empty and every rule passing, so the
  // reach of the scan is asserted before any rule is trusted.
  it('scans the source tree and the theme block it checks against', () => {
    expect(files.length).toBeGreaterThan(0)
    expect(namedColours(css).size).toBeGreaterThan(0)
  })

  it('reaches a token by its theme name, never by its variable path', () => {
    const named = namedColours(css)
    const offenders: string[] = []
    for (const file of files) {
      const source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(/\[var\((--[\w-]+)\)\]/g)) {
        const colour = named.get(match[1]!)
        if (colour)
          offenders.push(
            `${match[0]}  (${relative(file)}) → use bg-${colour} / text-${colour} / border-${colour}`
          )
      }
    }

    expect(
      offenders,
      `These tokens already have a name in @theme inline:\n${offenders.join('\n')}`
    ).toEqual([])
  })

  it('explains every important modifier, because it is an argument the component lost', () => {
    const offenders: string[] = []
    for (const file of files) {
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, index) => {
        // Only inside a class list: a non-null assertion is also a `!`, and it
        // needs no explanation.
        if (!/class(Name)?=/.test(line)) return
        for (const quoted of line.matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)) {
          const list = quoted[1] ?? quoted[2] ?? quoted[3] ?? ''
          const important = list
            .split(/\s+/)
            .filter((token) => token.endsWith('!') && token.length > 1)
          if (!important.length) continue
          if (line.includes('//')) continue
          offenders.push(
            `${important.join(' ')}  (${relative(file)}:${index + 1})`
          )
          break
        }
      })
    }

    expect(
      offenders,
      `Add a comment saying why the modifier is needed, or fix the primitive:\n${offenders.join('\n')}`
    ).toEqual([])
  })

  it('states a size by a name on the scale, not as a number at the call site', () => {
    // A size written as a number is a design decision with no name: retuning a
    // section title means finding every place it happens to be 17px. A
    // structural value is exempt: a viewport cap, a column template, and the two
    // shadcn variables driven at runtime are not points on a scale.
    const exempt = [
      'max-h-[92vh]',
      'max-h-[min(24rem,var(--available-height))]',
      'max-h-[min(55vh,38.75rem)]',
      'min-w-[var(--anchor-width)]',
      'origin-[var(--transform-origin)]',
      'max-w-[40vw]',
      'max-w-[calc(100%-2rem)]',
      'grid-cols-[1rem_1fr]',
      'grid-cols-[minmax(0,1.1fr)_minmax(17.5rem,.8fr)]',
      'h-[min(52vh,26.875rem)]'
    ]
    const numeric =
      /(?:^|[\s"':])\S*?-\[(?![^\]]*(?:vw|vh|%|var\(|fr|rem|calc|min\(|max\())[^\]]*(?:px|em|%)[^\]]*\]/g

    const offenders: string[] = []
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(numeric)) {
        const token = match[0].trim().replace(/^[\s"':]+/, '')
        if (exempt.includes(token)) continue
        if (exempt.some((allowed) => token.includes(allowed))) continue
        const line = text.slice(0, match.index).split('\n').length
        offenders.push(`${relative(file)}:${line} ${token}`)
      }
    }

    expect(offenders).toEqual([])
  })

  it('passes a computed value as a CSS variable rather than an inline style', () => {
    const offenders: string[] = []
    for (const file of files) {
      const source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(/style=\{\{([\s\S]*?)\}\}/g)) {
        const body = match[1]!.trim()
        // The one accepted shape: a custom property the stylesheet or a utility
        // reads, so the value stays a theme concern with a name.
        if (/^'--[\w-]+'/.test(body)) continue
        offenders.push(`${match[0].slice(0, 40)}…  (${relative(file)})`)
      }
    }

    expect(
      offenders,
      `Compute the value into a CSS variable and style it with a utility:\n${offenders.join('\n')}`
    ).toEqual([])
  })
})
