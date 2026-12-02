/**
 * What the build says about itself, read back from the files it wrote.
 *
 * `vite-headers.ts` applies the cross-origin policy in three places, and two of
 * them only exist in `dist`: the `_headers` file a host reads, and the policy
 * inlined into the document for a gateway that reads no such file. A hook that
 * stops emitting one of them fails here rather than in someone's sign-in.
 *
 * Run by `pnpm build`, so the artifact CI produces is the artifact checked.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dist = join(import.meta.dirname, '..', 'dist')
const read = (name) => {
  try {
    return readFileSync(join(dist, name), 'utf8')
  } catch {
    throw new Error(`the build wrote no ${name}`)
  }
}

const problems = []
const expect = (ok, message) => {
  if (!ok) problems.push(message)
}

const index = read('index.html')
const bridge = read('redirect.html')
const relay = read('popup-relay.html')
const headers = read('_headers')

// The policy travels inside the document for a gateway that sets none of its own,
// and it has to be reached by the parser before the script it vouches for.
const meta = index.indexOf('http-equiv="Content-Security-Policy"')
const inline = index.indexOf('<script>')
expect(meta !== -1, 'index.html carries no inlined policy')
expect(
  meta !== -1 && inline !== -1 && meta < inline,
  'the inlined policy comes after the script it has to cover'
)

// The hash in that policy is the hash of the text actually inlined. Deriving both
// from one function is what keeps them together; this reads the result.
const policied = /Content-Security-Policy" content="([^"]+)"/.exec(index)?.[1]
const script = /<script>([\s\S]*?)<\/script>/.exec(index)?.[1]
expect(policied !== undefined, 'the inlined policy has no content')
expect(script !== undefined, 'index.html inlines no script')
if (policied && script) {
  const hash = createHash('sha256').update(script).digest('base64')
  expect(
    policied.includes(`'sha256-${hash}'`),
    'the inlined policy names a hash of text it does not vouch for'
  )
  expect(
    policied.includes("script-src 'self'"),
    'the inlined policy allows no script from this origin'
  )
}

// The bridge is a different document with a different job.
expect(
  !bridge.includes('SozosTheme'),
  'the theme script is inlined into the OneDrive bridge, which paints nothing'
)
expect(
  !bridge.includes('Content-Security-Policy'),
  'the OneDrive bridge carries the app policy, which nothing here can exercise'
)

// The relay page is the other document with its own job, and the app's policy
// there would name sources it may not reach.
expect(
  !relay.includes('Content-Security-Policy'),
  "MSAL's relay page carries the app policy, which it may not follow"
)

// The pair, in file order: the broad rule first, the detach after it.
const coop = headers.indexOf(
  'Cross-Origin-Opener-Policy: same-origin-allow-popups'
)
const detach = headers.indexOf('! Cross-Origin-Opener-Policy')
expect(coop !== -1, '_headers sends no cross-origin policy')
expect(detach !== -1, '_headers never detaches the policy for the bridge')
expect(
  coop !== -1 && detach !== -1 && coop < detach,
  '_headers detaches the policy before it is added, which detaches nothing'
)
// The detach belongs to the bridge's own block: a detach above the path it is
// meant for removes nothing, and the bridge keeps the policy that severs it.
expect(
  /\/redirect\.html\n\s+! Cross-Origin-Opener-Policy/.test(headers),
  '_headers detaches the policy somewhere other than the bridge block'
)
// The relay page needs the same detach for the same reason: it reads whether the
// Microsoft window is still open, and COOP is what forbids that read.
expect(
  /\/popup-relay\.html\n\s+! Cross-Origin-Opener-Policy/.test(headers),
  "_headers serves MSAL's relay page with the policy it cannot work under"
)
expect(
  headers.includes('immutable'),
  '_headers lets a fingerprinted asset be cached'
)

function readdirOrEmpty() {
  try {
    return readdirSync(join(dist, 'assets'))
  } catch {
    return []
  }
}

// The mock is a test tool: a build that ships it would answer requests for
// someone who is not a test.
expect(
  !read('index.html').includes('mockServiceWorker') &&
    !readdirOrEmpty().some((name) => name.includes('mockServiceWorker')),
  'the build includes the request mock'
)

/* oxlint-disable no-console -- a build step reports to the build log: the result of
   this check is what a person sees at the end of `pnpm build` */
if (problems.length > 0) {
  console.error(
    'The build is not servable:\n' + problems.map((p) => `  - ${p}`).join('\n')
  )
  process.exit(1)
}
console.log('build: document, bridge and _headers agree')
/* oxlint-enable no-console */
