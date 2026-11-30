import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { shipHeaders } from '@/../vite-headers'
import { themeInitSource } from '@/../vite-theme-init'

/**
 * The build half of the first-paint theme.
 *
 * `theme-init.js` is inlined into `<head>` by `vite-theme-init.ts`. That the
 * inlined text decides the palette is a browser question and lives beside this
 * file in `theme-init.test.tsx`; what is left here is the build's own promise,
 * which only a file read can answer.
 */
/** The plugin's own answer for the app's entry document, as a build gives it. */
function transform(html: string, path = '/'): string {
  const plugin = shipHeaders()
  // The policy is applied to the built app only: the dev server's hot replacement
  // runs over a socket and an inline bootstrap this policy refuses by design.
  ;(plugin.configResolved as unknown as (config: { command: string }) => void)({
    command: 'build'
  })
  const hook = plugin.transformIndexHtml as unknown as (
    html: string,
    context: { path: string; filename: string }
  ) => string
  return hook(html, { path, filename: 'index.html' })
}

const indexHtml = readFileSync(
  ['apps/web/index.html', 'index.html']
    .map((layout) => join(process.cwd(), layout))
    .find((candidate) => existsSync(candidate)) ?? 'index.html',
  'utf8'
)

it('inlines the one implementation, and the document holds no second copy', () => {
  expect(themeInitSource()).toContain('SozosTheme')
  // The document receives exactly the text that was hashed for its policy: a tag
  // descriptor would be re-indented on the way in, and the hash would name bytes
  // the document never held.
  const html = transform(
    '<html><head><title>x</title></head><body></body></html>'
  )
  expect(html).toContain(`<script>${themeInitSource()}</script>`)
  // One owner: the decision is in the module the app imports, and the HTML inlines
  // that module's text, so a change to one cannot leave the other behind. The one
  // script the document names is the entry module; the two `theme-color` metas are
  // media queries for the browser's own chrome, and decide nothing the page paints.
  expect(indexHtml).not.toContain('localStorage')
  expect(indexHtml.match(/<script/g) ?? []).toHaveLength(1)
})

it('leaves the OneDrive bridge as it is', () => {
  const bridge = '<html><head></head><body></body></html>'
  expect(transform(bridge, '/redirect.html')).toBe(bridge)
})

it('injects nothing while the dev server is drawing', () => {
  const html = '<html><head></head><body></body></html>'
  const plugin = shipHeaders()
  ;(plugin.configResolved as unknown as (config: { command: string }) => void)({
    command: 'serve'
  })
  const hook = plugin.transformIndexHtml as unknown as (
    html: string,
    context: { path: string; filename: string }
  ) => string
  expect(hook(html, { path: '/', filename: 'index.html' })).toBe(html)
})
