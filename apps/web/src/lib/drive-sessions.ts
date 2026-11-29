import type { AuthSession } from '@sozos/contracts'

/**
 * Where a drive's sign-in is stored between reloads.
 *
 * The Sia app key stays in the worker and ends with the tab, because it is root
 * authority over everything the app owns. A drive token is an ordinary bearer
 * credential with a short life and a provider-side revocation, so it is kept here
 * and asked for again only once it has expired.
 *
 * `sessionStorage` holds it: a reload keeps the drive connected, closing the tab
 * ends it, and the token never outlives the work it was granted for. It is also the storage MSAL offers for its own cache, so
 * OneDrive renews silently inside the same lifetime.
 */
/*
 * Google keeps an access token here; a refresh token needs a client secret in the code
 * exchange, and this bundle holds none. A reload
 * renews silently while the Google session lives (see the provider's
 * restoreSession comment); the stored token is what bridges the reload itself.
 */
const PREFIX = 'sozos.drive-session.'

/** A token about to expire counts as expired. The margin allows for clock drift. */
const SKEW_MS = 60_000

function store(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null
  } catch {
    // Storage can be refused outright (private modes, blocked cookies). A drive that
    // needs a fresh sign-in still works.
    return null
  }
}

/** Only the four fields that make a session, so nothing extra is ever written. */
function stored(session: AuthSession): AuthSession {
  return {
    accessToken: session.accessToken,
    expiresAt: session.expiresAt,
    scopes: session.scopes,
    ...(session.refreshToken === undefined
      ? {}
      : { refreshToken: session.refreshToken })
  }
}

function isSession(value: unknown): value is AuthSession {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<AuthSession>
  return (
    typeof candidate.accessToken === 'string' &&
    candidate.accessToken.length > 0 &&
    typeof candidate.expiresAt === 'number' &&
    Number.isFinite(candidate.expiresAt) &&
    Array.isArray(candidate.scopes) &&
    (candidate.refreshToken === undefined ||
      typeof candidate.refreshToken === 'string')
  )
}

/** Still valid, or renewable from a refresh token the provider issued. */
function usable(session: AuthSession): boolean {
  if (session.refreshToken) return true
  return session.expiresAt - SKEW_MS > Date.now()
}

export function saveDriveSession(provider: string, session: AuthSession): void {
  try {
    store()?.setItem(`${PREFIX}${provider}`, JSON.stringify(stored(session)))
  } catch {
    // A full or refused quota costs the next reload, nothing else.
  }
}

/**
 * The stored session whatever its age, without deciding what to do about it.
 *
 * Reading is separate from judging because the judgement needs the provider: one
 * with its own cached account can renew a lapsed token, and one without cannot.
 * Peeking also avoids building a provider just to find out nobody is signed in.
 */
function readRaw(provider: string): string | null {
  try {
    return store()?.getItem(`${PREFIX}${provider}`) ?? null
  } catch {
    return null
  }
}

export function peekDriveSession(provider: string): AuthSession | null {
  const raw = readRaw(provider)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return isSession(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function loadDriveSession(
  provider: string,
  options: { allowExpired?: boolean } = {}
): AuthSession | null {
  const parsed = peekDriveSession(provider)
  // An expired access token can still be renewable: a provider holding its own cached
  // account (MSAL) renews it without a popup, so callers that know how to renew ask
  // for the session anyway and keep the failure explicit.
  if (!parsed || (!usable(parsed) && !options.allowExpired)) {
    // A record this code cannot read is dropped, so the next reload does not trip over
    // the same bytes.
    if (readRaw(provider)) clearDriveSession(provider)
    return null
  }
  return parsed
}

export function clearDriveSession(provider: string): void {
  try {
    store()?.removeItem(`${PREFIX}${provider}`)
  } catch {
    // Nothing to undo if storage is unavailable.
  }
}

export function clearDriveSessions(): void {
  for (const provider of driveSessionProviders()) clearDriveSession(provider)
}

/** Providers with something stored, so a caller can look before it creates one. */
export function driveSessionProviders(): string[] {
  const found: string[] = []
  try {
    const backing = store()
    if (!backing) return found
    for (let index = 0; index < backing.length; index++) {
      const key = backing.key(index)
      if (key?.startsWith(PREFIX)) found.push(key.slice(PREFIX.length))
    }
  } catch {
    return found
  }
  return found
}
