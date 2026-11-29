import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { themeInitSource, themeInitTags } from '@/../vite-theme-init'

/**
 * The build half of the first-paint theme.
 *
 * `theme-init.js` is inlined into `<head>` by `vite-theme-init.ts`. That the
 * inlined text decides the palette is a browser question and lives beside this
 * file in `theme-init.test.tsx`; what is left here is the build's own promise,
 * which only a file read can answer.
 */
const indexHtml = readFileSync(
  ['apps/web/index.html', 'index.html']
    .map((layout) => join(process.cwd(), layout))
    .find((candidate) => existsSync(candidate)) ?? 'index.html',
  'utf8'
)

it('inlines the one implementation, and the document holds no second copy', () => {
  expect(themeInitSource()).toContain('SozosTheme')
  expect(themeInitTags()[0]?.children).toBe(themeInitSource())
  // One owner: the decision is in the module the app imports, and the HTML inlines
  // that module's text, so a change to one cannot leave the other behind.
  expect(indexHtml).not.toContain('localStorage')
  expect(indexHtml).not.toContain('prefers-color-scheme')
})
