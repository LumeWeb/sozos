import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repo = fileURLToPath(new URL('../../../../', import.meta.url))

function sources(root: string): string[] {
  const found: string[] = []
  const walk = (path: string) => {
    for (const entry of readdirSync(path)) {
      if (entry === 'node_modules' || entry === '__tests__' || entry === 'dist')
        continue
      const full = join(path, entry)
      if (statSync(full).isDirectory()) walk(full)
      else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry))
        found.push(full)
    }
  }
  walk(root)
  return found
}

/**
 * A write, however the global it hangs off is spelled.
 *
 * The member is named rather than matched as `\bconsole\s*\.`: prose ends a
 * sentence with "the console.", and a guard that cries wolf is a guard somebody
 * deletes. Every real console member is lowercase, so naming them keeps the
 * pattern honest in both directions.
 */
const WRITE =
  /\bconsole\s*\.\s*(?:log|warn|error|debug|info|trace|table|dir|group|groupCollapsed|groupEnd|assert|count|countReset|time|timeEnd|timeLog|clear|profile|profileEnd|memory)\b|\bconsole\s*\(/

describe('the console matcher', () => {
  it('catches a write through any of the globals it hides behind', () => {
    for (const text of [
      'console.log(1)',
      'window.console.error(1)',
      'self.console.debug(value)',
      'globalThis.console.warn("x")',
      'globalThis . console . info(1)',
      'if (a) console.table(rows)',
      'console.groupEnd()',
      'console.timeEnd("label")',
      'window.console.profileEnd()',
      'console("bare call")'
    ])
      expect(WRITE.test(text), text).toBe(true)
  })

  it('leaves prose and other members alone', () => {
    for (const text of [
      'nothing is written to the console. That is the point.',
      'globalThis.postMessage(message)',
      'globalThis.addEventListener("message", listener)',
      'reporter.consoles = []',
      'the consoleless build',
      // The shape a doc comment takes when it explains where a failure goes.
      'nothing reaches the console. Error details go to the sink.'
    ])
      expect(WRITE.test(text), text).toBe(false)
  })
})

/**
 * One writer, so that "why is nothing in the console" and "why is everything in
 * the console" both have one answer: `libs/diagnostics` is the only package that
 * touches it, and the lint rule keeps it that way for everything else.
 */
describe('the app writes to the console', () => {
  it('only through the sink that owns it', () => {
    const roots = [
      ...readdirSync(join(repo, 'apps')).map((name: string) =>
        join(repo, 'apps', name, 'src')
      ),
      ...readdirSync(join(repo, 'libs')).map((name: string) =>
        join(repo, 'libs', name, 'src')
      )
    ]
    const offenders = roots
      .flatMap((root) => {
        try {
          return sources(root)
        } catch {
          return []
        }
      })
      .filter((file) => !file.includes(join('libs', 'diagnostics')))
      .flatMap((file) => {
        const text = readFileSync(file, 'utf8')
        return WRITE.test(text) ? [file.slice(repo.length)] : []
      })
    expect(offenders).toEqual([])
  })
})
