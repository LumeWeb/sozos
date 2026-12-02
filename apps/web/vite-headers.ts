import { createHash } from 'node:crypto'
import type { Connect, Plugin } from 'vite'
import { themeInitSource } from './vite-theme-init'

/**
 * How this app is served: the headers a browser is given, in one place.
 *
 * Three readers, one list. The dev server and the preview server apply the
 * cross-origin policy themselves, because a window that cannot reach its opener
 * cannot finish a popup sign-in. The build writes the whole list to `_headers`,
 * the file Cloudflare Pages and Netlify read, and inlines the policy into
 * `index.html` as a `<meta>`.
 *
 * The `<meta>` is not a second copy for its own sake. A site on IPFS is served by
 * a gateway, and the IPFS specifications cover `_redirects` (IPIP-0002) but not
 * `_headers`: response headers there are the gateway's, set from `Cache-Control`
 * and `Etag` rules the content cannot influence. So a policy that has to reach a
 * visitor through IPFS has to travel inside the document.
 */
export const POPUP_COOP = 'same-origin-allow-popups'

/** OneDrive signs in by redirecting, and this page hands the reply back. */
export const BRIDGE_PATH = '/redirect.html'

/**
 * The page a drive's sign-in library opens in place of the provider, so the
 * window watching the sign-in stays on this origin.
 *
 * It is the second page here that must be served without COOP: under that policy
 * a cross-origin window's `closed` cannot be read, so a person who closes the
 * provider's window leaves the library waiting out its timeout for one that is
 * gone. What runs on the page is the drive's, not the site's.
 */
export const RELAY_PATH = '/popup-relay.html'

/**
 * The hash of the text that gets inlined into `<head>`.
 *
 * The policy has to name the exact bytes of that script, so the bytes and the
 * hash come from one function. A hash copied by hand goes stale on the next edit
 * and takes the first paint's theme with it.
 */
export function scriptHash(source: string = themeInitSource()): string {
  return `'sha256-${createHash('sha256').update(source).digest('base64')}'`
}

/**
 * The directives a `<meta>` cannot carry. The HTML specification has the browser
 * ignore `frame-ancestors` in a meta and say so, so the copy of the policy that
 * travels inside the document leaves it out; the copy the host applies keeps it.
 */
const headerOnly = ['frame-ancestors']

export function contentSecurityPolicy(
  source: string = themeInitSource(),
  { inDocument = false }: { readonly inDocument?: boolean } = {}
): string {
  const directives = [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "form-action 'self'",
    // A provider's approval page is opened in its own tab and never framed by
    // this app, and this app is not a page another one frames.
    "frame-ancestors 'none'",
    // The one script this app runs from elsewhere is Google's identity client.
    // The Sia SDK compiles its own WebAssembly in the worker, and compiling
    // WebAssembly is what this keyword permits: without it the worker refuses
    // every session, and `unsafe-eval` is not implied and not wanted.
    `script-src 'self' 'wasm-unsafe-eval' ${scriptHash(source)} https://accounts.google.com`,
    // The primitives write style attributes, so inline style is how they work.
    "style-src 'self' 'unsafe-inline'",
    // A preview is drawn from bytes this page already holds, never fetched.
    "img-src 'self' data: blob:",
    "font-src 'self'",
    // Any https origin, because two of them are the person's to type: a
    // self-hosted Nextcloud, and an indexer address the setup screen accepts.
    // Everything else is named above.
    "connect-src 'self' https:",
    // Microsoft's silent sign-in runs in a frame of its own; nothing else may be
    // framed.
    'frame-src https://login.microsoftonline.com',
    "worker-src 'self' blob:",
    "manifest-src 'self'"
  ]
  return (
    inDocument
      ? directives.filter(
          (directive) => !headerOnly.some((name) => directive.startsWith(name))
        )
      : directives
  ).join('; ')
}

/**
 * `_headers`, in the format Cloudflare Pages and Netlify read.
 *
 * Rules apply in file order and a leading `!` detaches a header an earlier rule
 * added, which is why the bridge's block comes after the broad one.
 */
export function headersFile(source: string = themeInitSource()): string {
  return `# What this app is served with. Applied by the host that serves \`dist\`;
# an IPFS gateway reads no such file, which is why the policy is also inlined in
# index.html and why the popup path answers over a BroadcastChannel as well.

/*
  Cross-Origin-Opener-Policy: ${POPUP_COOP}
  Content-Security-Policy: ${contentSecurityPolicy(source)}
  X-Content-Type-Options: nosniff
  Referrer-Policy: same-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()

# The OneDrive bridge hands a reply to the window that opened it and stops
# existing. A page with COOP cannot reach that window, so this one is served
# without it. It is also the page OneDrive's silent renewal loads in a hidden
# frame of this origin, so it is the one page here that may be framed — by this
# origin, which is the only one that frames it.
${BRIDGE_PATH}
  ! Cross-Origin-Opener-Policy
  Content-Security-Policy: ${bridgePolicy()}

# The relay page opens the provider's window and then asks it, over the opener,
# whether it is still open. Same detach, same reason: the read that notices a
# closed window is the one COOP forbids. It is served for one provider and runs
# that provider's module; nothing frames it.
${RELAY_PATH}
  ! Cross-Origin-Opener-Policy
  Content-Security-Policy: ${relayPolicy()}

# Every file in here carries a content hash in its name.
/assets/*
  Cache-Control: public, max-age=31536000, immutable
`
}

/** The bridge's own policy: one module of its own, and this origin may frame it. */
function bridgePolicy(): string {
  return [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "script-src 'self'",
    "frame-ancestors 'self'"
  ].join('; ')
}

/** The relay page's own policy: one module of its own, and no frame around it. */
function relayPolicy(): string {
  return [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "frame-ancestors 'none'"
  ].join('; ')
}

function servePopupCoop(middlewares: Connect.Server) {
  middlewares.use((req, res, next) => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost')
    if (pathname !== BRIDGE_PATH && pathname !== RELAY_PATH)
      res.setHeader('Cross-Origin-Opener-Policy', POPUP_COOP)
    next()
  })
}

/**
 * The element written into `<head>`, and the text its hash is computed from.
 *
 * Vite re-indents the children of a tag it injects, which would put different
 * bytes in the document than the ones hashed. So the tag is built here, as a
 * string, and the document receives exactly what `scriptHash` was given.
 */
function headTags(source: string) {
  const policy = contentSecurityPolicy(source, { inDocument: true })
  return (
    `<meta http-equiv="Content-Security-Policy" content="${policy}" />` +
    `<script>${source}</script>`
  )
}

export function shipHeaders(): Plugin {
  let build = false
  return {
    name: 'sozos-ship-headers',
    configResolved: (config) => {
      build = config.command === 'build'
    },
    configureServer: (server) => servePopupCoop(server.middlewares),
    configurePreviewServer: (server) => servePopupCoop(server.middlewares),
    transformIndexHtml: (html, context) => {
      // The bridge and the relay page are not this app: each loads one module
      // and is gone. A policy and a first-paint theme there decide nothing, and
      // the app's policy names sources neither of them may reach.
      if (context.path === BRIDGE_PATH || context.path === RELAY_PATH)
        return html
      // A policy for the built app: the dev server runs hot replacement over a
      // socket and an inline bootstrap, which this policy refuses by design.
      if (!build) return html
      // Directly after `<head>`, which puts the policy before every element it
      // has to govern: a policy covers what the parser reaches after it.
      const source = themeInitSource()
      return html.replace(
        /<head[^>]*>/i,
        (head) => `${head}${headTags(source)}`
      )
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: '_headers',
        source: headersFile()
      })
    }
  }
}
