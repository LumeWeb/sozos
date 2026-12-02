/**
 * The drive a press sent the page away from, for the load that comes back.
 *
 * A drive that signs in by redirecting cannot answer the press that sent it: the
 * tab is Microsoft's until it is ours again. Two things have to survive that
 * gap — which drive was being connected, and which screen the person was on —
 * and neither is in the URL Microsoft hands back.
 */
const KEY = 'sozos.returning-drive'

interface ReturningDrive {
  /** The drive that asked, by registry key. */
  name: string
  /** The hash route the person left, so the returning page lands where they were. */
  route: string
}

function store(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null
  } catch {
    return null
  }
}

/** Written before the page leaves, because nothing after that runs. */
export function rememberReturningDrive(name: string, route: string): void {
  try {
    store()?.setItem(KEY, JSON.stringify({ name, route }))
  } catch {
    // Storage refused: the returning page asks for a sign-in, which is the
    // answer a blocked-storage browser already gives.
  }
}

/** Read once, on the load that came back. */
export function takeReturningDrive(): ReturningDrive | null {
  const raw = store()?.getItem(KEY) ?? null
  try {
    store()?.removeItem(KEY)
  } catch {
    // Nothing was read, and nothing can be cleared.
  }
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const { name, route } = parsed as Partial<ReturningDrive>
    if (typeof name !== 'string' || !name) return null
    // A hash route: the app is one static file, and its screens live after `#`.
    if (typeof route !== 'string' || !route.startsWith('#')) return null
    return { name, route }
  } catch {
    return null
  }
}

/**
 * Whether this URL carries a sign-in answer, whichever drive asked for it.
 *
 * Read before any drive is built: a page that came back from a sign-in has one
 * chance to take the answer out of the address bar before the router reads it,
 * and no drive should be started on a page that did not come back from one.
 */
export function hasSignInResponse(url: URL): boolean {
  const params = new URLSearchParams(url.hash.replace(/^#/, ''))
  const search = url.searchParams
  const present = (key: string): boolean => params.has(key) || search.has(key)
  return present('code') || present('error')
}
