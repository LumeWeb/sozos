import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import {
  BRIDGE_PATH,
  POPUP_COOP,
  RELAY_PATH,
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

it('sends the popup policy everywhere, and detaches it for the bridge', () => {
  const file = headersFile(source)
  const broad = file.indexOf('/*')
  const bridge = file.indexOf(BRIDGE_PATH)
  const detach = file.indexOf('! Cross-Origin-Opener-Policy')
  expect(file).toContain(`Cross-Origin-Opener-Policy: ${POPUP_COOP}`)
  // Rules apply in file order, so a detach has to follow the rule it undoes:
  // placed above it, it would remove nothing and the bridge would keep the policy
  // that severs it from the window it answers.
  expect(broad).toBeLessThan(bridge)
  expect(bridge).toBeLessThan(detach)
  // Detaching it is the whole point of the bridge's block; the bridge gets no
  // second rule that hands it back.
  expect(file.slice(detach)).not.toContain('Cross-Origin-Opener-Policy:')
})

it('serves the relay page without COOP, and reaches nothing of its own', () => {
  const file = headersFile(source)
  const block = file.slice(file.indexOf(RELAY_PATH))
  const lines = block.split('\n')
  // The relay page opens the provider's window and asks whether it is still
  // open, which is the read COOP forbids: it gets the bridge's detach, and no
  // second rule that hands the policy back.
  expect(lines[1]).toBe('  ! Cross-Origin-Opener-Policy')
  const policy = lines
    .find((line) => line.startsWith('  Content-Security-Policy: '))
    ?.slice('  Content-Security-Policy: '.length)
  // It is a page of this origin that runs one module: no Google client, no
  // https at large, and nothing frames it.
  expect(sources(policy!, 'script-src')).toEqual(["'self'"])
  expect(policy).not.toContain('https:')
  expect(sources(policy!, 'frame-ancestors')).toEqual(["'none'"])
  // The app's own policy still names the Google client it does load.
  expect(contentSecurityPolicy(source)).toContain('https://accounts.google.com')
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
