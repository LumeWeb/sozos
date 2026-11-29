// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compile } from 'tailwindcss'
import { describe, expect, it } from 'vitest'

import { ARTWORK_CLASSES } from '@/index-css-allowlist'

/**
 * Every class in the markup has to be a class Tailwind actually produced.
 *
 * index-css-guard.test.ts keeps the stylesheet from growing classes; this keeps
 * the markup from asking for classes no rule defines. A named class deleted in
 * one file and still written in another leaves a control without its box, and
 * nothing else objects: an undefined class resolves to nothing and is not an
 * error anywhere.
 *
 * A token counts as real only if Tailwind emits a rule for it. Anything else is
 * either a typo or a leftover, and the fix is utilities, a primitive, or a
 * `data-slot` hook, not a new class.
 */

// Relative to this file, so it reads the same from the repo root or the package.
const SRC = fileURLToPath(new URL('..', import.meta.url))

/**
 * Utilities that carry no hyphen or bracket. Everything else has to look like a
 * utility (`text-…`, `[&_p]:…`, `hover:…`) to be treated as one, which is what
 * keeps prose out: "Waiting to start" is not a class, `waiting-behind-the-block`
 * could only be one.
 */
const PLAIN = new Set([
  'flex',
  'grid',
  'block',
  'inline',
  'hidden',
  'contents',
  'table',
  'list',
  'absolute',
  'relative',
  'fixed',
  'sticky',
  'static',
  'truncate',
  'underline',
  'uppercase',
  'lowercase',
  'italic',
  'border',
  'shadow',
  'outline',
  'grow',
  'shrink',
  'antialiased',
  'rounded',
  'transition',
  'collapse',
  'visible',
  'sr-only',
  'break-all',
  'break-words'
])

/**
 * Markers Tailwind emits nothing for, because they exist for other utilities to
 * hang off: `.peer` styles nothing, `peer-checked:` does.
 */
const MARKERS = new Set(['group', 'peer'])

const looksLikeUtility = (token: string) =>
  PLAIN.has(token) || /[-[:]/.test(token)

/** Every quoted string in an expression: a template literal counts as one. */
const QUOTED_LITERAL = /'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g

/** A comparison's operand is a value the code tests, not a class it asks for. */
const withoutComparisons = (expression: string) =>
  expression.replace(/[!=]==\s*(['"`])[^'"`]*\1/g, '')

type Source = { path: string; text: string }

/** The value of every `className=`, with nested JSX walked past, not swallowed. */
function classNameValues(source: string): { value: string; quoted: boolean }[] {
  const values: { value: string; quoted: boolean }[] = []
  const needle = 'className='
  let cursor = source.indexOf(needle)
  while (cursor !== -1) {
    let index = cursor + needle.length
    const first = source[index]
    if (first === '"' || first === "'") {
      const end = source.indexOf(first, index + 1)
      values.push({ value: source.slice(index + 1, end), quoted: true })
      index = end + 1
    } else if (first === '{') {
      let depth = 0
      let end = index
      for (; end < source.length; end += 1) {
        if (source[end] === '{') depth += 1
        else if (source[end] === '}') {
          depth -= 1
          if (depth === 0) break
        }
      }
      values.push({ value: source.slice(index + 1, end), quoted: false })
      index = end + 1
    }
    cursor = source.indexOf(needle, index)
  }
  return values
}

function collect(sources: Source[]) {
  const candidates = new Map<string, string>()
  const unresolved: string[] = []

  const add = (text: string, file: string) => {
    // An interpolation holding prose ("No drive yet") contributes no class.
    if (/\s/.test(text) && !/[-[:]/.test(text)) return
    for (const token of text.split(/\s+/)) {
      if (!token || token.includes('$')) continue
      // A class starts and ends with something a selector can end on; `variant:`
      // and `cn(` are punctuation from the expression and are skipped. A
      // negative utility starts with a hyphen and a slash holds an opacity or a
      // fraction, so both belong to the class.
      if (!/^-?[a-z[!].*[a-z0-9\].%]$/i.test(token)) continue
      if (!/^[a-z0-9!_\-[\]/:.,#%&*+>~=]+$/.test(token)) continue
      if (!candidates.has(token)) candidates.set(token, file)
    }
  }

  /** Every class list the file keeps in a constant, by name. */
  const listsIn = (source: string, file: string) => {
    const named = new Set<string>()
    // The value may sit under a comment explaining it (ui/folder-action.ts).
    for (const match of source.matchAll(
      /const\s+(\w+)\s*=\s*(?:\/\/[^\n]*\n\s*)*([`'])([\s\S]*?)\2/g
    )) {
      const [, name, , value] = match
      const list = value!
      if (!/[-[:]/.test(list)) continue
      if (!listsLikeClasses(list)) continue
      named.add(name!)
      add(list.replace(/\$\{[^}]*\}/g, ''), file)
      for (const inner of list.matchAll(/\$\{([^}]*)\}/g)) {
        for (const literal of inner[1]!.matchAll(QUOTED_LITERAL)) {
          const text = literal[1] ?? literal[2] ?? literal[3] ?? ''
          if (/-|\[|:/.test(text) && !/\s.*[A-Z]/.test(text)) add(text, file)
        }
      }
    }
    return named
  }

  // Pass one: every class list kept in a constant, wherever it is declared, so
  // `className={smallRowButton}` resolves even when the string lives elsewhere.
  const named = new Set<string>()
  for (const { path: file, text: source } of sources) {
    for (const name of listsIn(source, file)) named.add(name)
  }

  // Pass two: what the markup asks for.
  for (const { path: file, text: source } of sources) {
    for (const { value: raw, quoted } of classNameValues(source)) {
      if (quoted) {
        add(raw, file)
        continue
      }
      // A bare identifier counts as class names only when its origin is visible.
      if (/^[A-Za-z_$][\w$]*$/.test(raw.trim())) {
        if (!named.has(raw.trim())) unresolved.push(`${raw.trim()}  (${file})`)
        continue
      }
      // A call passes class literals among its arguments: cn('relative gap-2',
      // className). A bare argument names a class list from the pass above, so
      // only the quoted text is read here.
      if (/^[\w$.]+\(/.test(raw.trim())) {
        for (const literal of withoutComparisons(raw).matchAll(
          QUOTED_LITERAL
        )) {
          add(literal[1] ?? literal[2] ?? literal[3] ?? '', file)
        }
        continue
      }
      if (!/['"`]/.test(raw)) {
        if (/[-[:]/.test(raw)) add(raw, file)
        continue
      }
      for (const inner of raw.matchAll(/\$\{([^}]*)\}/g)) {
        for (const literal of inner[1]!.matchAll(QUOTED_LITERAL)) {
          const text = literal[1] ?? literal[2] ?? literal[3] ?? ''
          if (/-|\[|:/.test(text) && !/\s.*[A-Z]/.test(text)) add(text, file)
        }
      }
      const value = withoutComparisons(raw).replace(/\$\{[^}]*\}/g, '')
      for (const literal of value.matchAll(QUOTED_LITERAL)) {
        const text = literal[1] ?? literal[2] ?? literal[3] ?? ''
        if (!/[-[:]/.test(text)) continue
        add(text, file)
      }
    }
  }
  return { candidates, unresolved }
}

/** `h-auto! rounded-sm text-caption!` is a class list; `width === 'wide'` is not. */
function listsLikeClasses(value: string) {
  const words = value
    .replace(/\$\{[^}]*\}/g, '')
    .split(/\s+/)
    .filter(Boolean)
  return words.length > 0
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    // Components hold class strings in `.ts` too (ui/folder-action.ts); lib/ is
    // full of storage keys and event names that only look like classes.
    const isComponentTs =
      entry.name.endsWith('.ts') && path.includes('/components/')
    const isSource = entry.name.endsWith('.tsx') || isComponentTs
    return isSource && !entry.name.includes('.test.') ? [path] : []
  })
}

const TAILWIND_CSS = join(
  dirname(
    createRequire(join(SRC, '../package.json')).resolve(
      'tailwindcss/package.json'
    )
  ),
  'index.css'
)

/** Where a package's CSS actually lives: an exported stylesheet, else a file. */
function styleEntry(id: string): string {
  if (id === 'tailwindcss') return TAILWIND_CSS
  const [name, ...rest] = id.split('/')
  const subpath = rest.join('/')
  for (const modules of [
    join(SRC, '../node_modules'),
    join(SRC, '../../../node_modules')
  ]) {
    const directory = join(modules, name!)
    try {
      const meta = JSON.parse(
        readFileSync(join(directory, 'package.json'), 'utf8')
      ) as {
        exports?: Record<string, { style?: string } | string>
        style?: string
        main?: string
      }
      const exported = meta.exports?.[subpath ? `./${subpath}` : '.']
      const entry =
        (typeof exported === 'object' ? exported.style : exported) ??
        meta.style ??
        meta.main ??
        subpath ??
        'index.css'
      return join(directory, entry)
    } catch {
      continue
    }
  }
  throw new Error(`cannot find the stylesheet for ${id}`)
}

const escape = (token: string) =>
  token.replace(/[^a-zA-Z0-9_-]/g, (character) => `\\${character}`)
const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

describe('class names in markup', () => {
  it('reads the class literals a call passes alongside its arguments', () => {
    const { candidates } = collect([
      {
        path: 'row.tsx',
        text: "<div className={cn('relative gap-2', 'text-nosuchtoken', className)} />"
      }
    ])

    expect([...candidates.keys()].sort()).toEqual([
      'gap-2',
      'relative',
      'text-nosuchtoken'
    ])
  })

  it('leaves a comparison value out of the class literals a call passes', () => {
    const { candidates } = collect([
      {
        path: 'row.tsx',
        text: "<div className={cn(width === 'max-w-wide' && 'max-w-narrow', 'gap-2')} />"
      }
    ])

    expect([...candidates.keys()].sort()).toEqual(['gap-2', 'max-w-narrow'])
  })

  it('reads a negative utility and a slash-modified one as a class', () => {
    const { candidates } = collect([
      {
        path: 'row.tsx',
        text: "<div className={cn('-mx-4 bg-muted/50', '-mx-44', 'bg-muted/51')} />"
      }
    ])

    expect([...candidates.keys()].sort()).toEqual([
      '-mx-4',
      '-mx-44',
      'bg-muted/50',
      'bg-muted/51'
    ])
  })

  it('are classes Tailwind generates', async () => {
    // The project's own entry, so `@theme` tokens (bg-card, border-input, …)
    // resolve the way they do in the build.
    const entry = readFileSync(join(SRC, 'index.css'), 'utf8')

    const compiler = await compile(entry, {
      base: SRC,
      async loadStylesheet(id, baseDir) {
        const path = id.startsWith('.')
          ? join(baseDir ?? SRC, id)
          : styleEntry(id)
        return {
          path,
          base: dirname(path),
          content: readFileSync(path, 'utf8')
        }
      }
    })

    const { candidates, unresolved } = collect(
      sourceFiles(SRC).map((path) => ({
        path,
        text: readFileSync(path, 'utf8')
      }))
    )
    const css = compiler.build([...candidates.keys()])

    const unstyled = [...candidates.entries()]
      // Only tokens shaped like a class list matter here: a bare word is a prop
      // value or a keyword, and those are caught by the identifier check below.
      .filter(([token]) => looksLikeUtility(token))
      .filter(([token]) => {
        if (MARKERS.has(token) || ARTWORK_CLASSES.has(token)) return false
        const selector = new RegExp(
          `\\.${escapeRegExp(escape(token))}(?![a-zA-Z0-9_-])`
        )
        return !selector.test(css)
      })
      .map(([token, file]) => `${token}  (${file})`)

    expect(
      unstyled,
      `These classes are asked for but Tailwind emits nothing for them:\n${unstyled.join('\n')}`
    ).toEqual([])

    // A class name passed through a prop belongs to the caller's file.
    expect(
      unresolved,
      `These className values are variables whose class list is not in this file:\n${unresolved.join('\n')}`
    ).toEqual([])
  })
})
