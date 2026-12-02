import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import {
  BRIDGE_PATH,
  contentSecurityPolicy,
  headersFile
} from '@/../vite-headers'
import { themeInitSource } from '@/../vite-theme-init'

/**
 * How the build says it has to be served.
 *
 * Two readers see this: a host that reads `_headers` (Cloudflare Pages, Netlify),
 * and a visitor of a site on IPFS, which gets no such file and only what the
 * document carries. The tests here hold the file and the policy it names; that
 * the built `dist` actually contains them is `scripts/check-build.mjs`, which
 * runs as part of the build.
 */
const source = themeInitSource()

/** The hash of the text, worked out here rather than asked for. */
const hash = `'sha256-${createHash('sha256').update(source).digest('base64')}'`

it('names the script it inlines, by the hash of its bytes', () => {
  expect(contentSecurityPolicy(source)).toContain(hash)
  // Derived, not remembered: a policy for other bytes names other bytes.
  expect(contentSecurityPolicy('console.log(1)')).not.toContain(hash)
})

it('a policy computed for the file is a policy for the file in the document', () => {
  // The two places that name the hash read it from one function, so a document
  // whose inlined script changed cannot keep a policy vouching for the old text.
  const policy = contentSecurityPolicy(source)
  const rewritten = source.replace('SozosTheme', 'OtherTheme')
  expect(contentSecurityPolicy(rewritten)).not.toBe(policy)
  expect(policy).not.toContain('OtherTheme')
})

it('lets the worker compile the WebAssembly its SDK needs', () => {
  const policy = contentSecurityPolicy(source)
  const script = policy
    .split(';')
    .map((directive) => directive.trim())
    .find((directive) => directive.startsWith('script-src'))

  // Compiling WebAssembly is its own permission: a policy without it refuses
  // every Sia session, and the app can do nothing about that at runtime.
  expect(script).toContain("'wasm-unsafe-eval'")
  // The permission is for compilation, not for running strings as code.
  expect(policy).not.toContain("'unsafe-eval'")
})

it('lets the app reach the two addresses a person supplies', () => {
  const connect = sources(contentSecurityPolicy(source), 'connect-src')
  // A self-hosted Nextcloud and a typed indexer address are not knowable at build
  // time, so the policy allows https rather than a list that would refuse them.
  expect(connect).toContain('https:')
  expect(connect).toContain("'self'")
  expect(connect).not.toContain('*')
  // Nothing unencrypted: every provider this app talks to serves https.
  expect(connect.join(' ')).not.toContain('http:')
})

it('is not a page another one frames, and frames no indexer', () => {
  const policy = contentSecurityPolicy(source)
  // Framing a provider's approval page was a decision this app used to make on a
  // provider's behalf; it makes none now, and nothing may frame this page either.
  expect(sources(policy, 'frame-ancestors')).toEqual(["'none'"])
  expect(sources(policy, 'frame-src')).toEqual([
    'https://login.microsoftonline.com'
  ])
  // A `<meta>` cannot state `frame-ancestors` — the browser ignores it there and
  // reports that it did — so the in-document copy leaves it to the headers.
  expect(
    sources(
      contentSecurityPolicy(source, { inDocument: true }),
      'frame-ancestors'
    )
  ).toEqual([])
  expect(headersFile(source)).toContain("frame-ancestors 'none'")
})

it('sends no opener policy, which is the one a drive needs absent', () => {
  const file = headersFile(source)
  // Under COOP a provider's cross-origin window reports `closed` as false
  // forever, and a sign-in library watching that read cannot tell a window
  // somebody closed from one still open. Google Identity Services watches it,
  // and Chrome names the policy in the console when the read is refused.
  expect(file).not.toContain('Cross-Origin-Opener-Policy')
  // The bridge keeps its own policy, which is a different one: this origin may
  // frame it for silent renewal, and nobody may frame the app.
  const policyOf = (text: string) =>
    /Content-Security-Policy: ([^\n]+)/.exec(text)?.[1] ?? ''
  const bridge = file.slice(file.indexOf(BRIDGE_PATH))
  expect(sources(policyOf(bridge), 'frame-ancestors')).toEqual(["'self'"])
  expect(sources(policyOf(file), 'frame-ancestors')).toEqual(["'none'"])
})

it('caches a fingerprinted asset, and lets the document be rechecked', () => {
  const file = headersFile(source)
  expect(file).toMatch(
    /\/assets\/\*\n\s+Cache-Control: public, max-age=\d+, immutable/
  )
  // `index.html` names the assets, so it is the one file that cannot be held: a
  // cached copy would point at a build that is gone.
  expect(
    file.slice(file.indexOf('/*'), file.indexOf(BRIDGE_PATH))
  ).not.toContain('Cache-Control')
})

it('carries the policy a host applies, not a sentence describing it', () => {
  const file = headersFile(source)
  const applied = /Content-Security-Policy: ([^\n]+)/.exec(file)?.[1]
  expect(applied).toBe(contentSecurityPolicy(source))
  expect(applied).toContain(hash)
})

/** The sources a directive lists, so a test can ask what a policy allows. */
function sources(policy: string, directive: string): string[] {
  return new RegExp(`${directive} ([^;]+)`).exec(policy)?.[1]?.split(' ') ?? []
}
