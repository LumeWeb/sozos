import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The text of the theme's first-paint script.
 *
 * The source is `src/lib/theme-init.js` — the same file the app imports — so the
 * theme is decided by one function whether the decision is made before the first
 * paint or by a click. An inline script is blocking and synchronous with no extra
 * request, which is what stops the white flash the file exists to prevent.
 *
 * It is inlined by `vite-headers.ts`, which also has to name its exact bytes in a
 * content policy: a hash of this text is only correct if the bytes that reach the
 * document are the bytes it was computed from, so the inlining and the hashing are
 * one step, in one place.
 */
/**
 * The file is found relative to the working directory: the config is loaded with
 * `apps/web` as the cwd, while the test runner loads this module from the
 * repository root. Both layouts are the same file.
 */
function sourceFile(): string {
  for (const layout of [
    'src/lib/theme-init.js',
    'apps/web/src/lib/theme-init.js'
  ]) {
    const candidate = join(process.cwd(), layout)
    if (existsSync(candidate)) return candidate
  }
  throw new Error('theme-init.js could not be found from ' + process.cwd())
}

export function themeInitSource(): string {
  const source = readFileSync(sourceFile(), 'utf8')
  // Inline scripts end at the first closing tag; a stray one would break the
  // document, so refuse to emit it.
  if (/<\/script/i.test(source))
    throw new Error('theme-init.js must not contain a closing script tag')
  return source
}
