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
        return /(^|[^.\w])console\s*\./.test(text)
          ? [file.slice(repo.length)]
          : []
      })
    expect(offenders).toEqual([])
  })
})
