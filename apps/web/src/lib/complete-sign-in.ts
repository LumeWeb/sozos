import type { AuthSession } from '@sozos/contracts'
import { cloudRegistry } from '@/plugins'
import { buildHost } from './build-host'
import { buildProvider } from './build-provider'
import { hasSignInResponse, takeReturningDrive } from './returning-drive'

/** A drive whose sign-in finished on the page that came back. */
export interface CompletedSignIn {
  name: string
  session: AuthSession
  /** The route the person left, for the app to land on once it has drawn. */
  route: string
}

let completed: CompletedSignIn | null = null

/**
 * The sign-in this load finished, once, and only if it finished one.
 *
 * Read after mount: the app is the only thing that can decide what a connected
 * drive means on screen, and it should not have to read the URL to find out.
 */
export function takeCompletedSignIn(): CompletedSignIn | null {
  const answer = completed
  completed = null
  return answer
}

/**
 * Finishes a sign-in that left this page, before anything is drawn.
 *
 * Two reasons this cannot wait for the app. The answer is in the address bar,
 * and the hash router would read Microsoft's `#code=…` as a route the moment it
 * mounts. And a drive that takes the answer late has to be told which drive it
 * was for, which is what the note written before the page left is for.
 *
 * Only a page that came back from a sign-in is asked: no drive is built, and no
 * library is loaded, on a page that did not leave.
 */
export async function completeReturningSignIn(): Promise<void> {
  const returning = takeReturningDrive()
  if (!returning) return
  const url = new URL(globalThis.location.href)
  if (!hasSignInResponse(url)) return
  const plugin = cloudRegistry.getPlugin(returning.name)
  if (!plugin) return
  const built = buildProvider(plugin, {
    host: buildHost(url.origin)
  })
  if (!built.ok) return
  const provider = built.provider
  if (!provider.completeSignIn) return
  // The answer is read once. Whether it was a session or a refusal, the URL is
  // put back to the screen the person left rather than the one Microsoft sent:
  // a drive that throws is still not a route the router may read.
  let session: AuthSession | null = null
  try {
    session = await provider.completeSignIn()
  } finally {
    scrub(url, returning.route)
  }
  if (!session) return
  completed = { name: plugin.name, session, route: returning.route }
}

/**
 * Puts the address bar back to the route the person left.
 *
 * `replaceState`, not an assignment: the page the sign-in returned to should not
 * become a history entry somebody returns to, and the app is already here.
 */
function scrub(url: URL, route: string): void {
  const clean = new URL(url.pathname, url.origin)
  clean.hash = route.replace(/^#/, '')
  if (globalThis.history?.replaceState)
    globalThis.history.replaceState(null, '', clean.toString())
}
