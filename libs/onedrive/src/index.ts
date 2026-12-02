import { getLogger } from '@logtape/logtape'
import { MS_AUTHORITY } from './authority'
import { SIGN_IN_RELAY_PAGE } from './relay'
import {
  PublicClientApplication,
  type AccountInfo,
  type AuthenticationResult
} from '@azure/msal-browser'
import { messageOf, validBinding } from '@sozos/contracts'
import {
  reviewedChildPath,
  checkListingChild,
  currentAncestorPath
} from '@sozos/contracts'
const log = getLogger(['sozos', 'cloud', 'onedrive'])

/** The folder answers an ancestry walk reads: id, name and the parent it reports. */
type AncestryRow = { id: string; name: string; parentId: string }

import type {
  AuthSession,
  ByteSize,
  EndpointBinding,
  FileResource,
  FolderResource,
  ResourceEntry,
  ProviderCapabilities,
  ReadFileExpectation
} from '@sozos/contracts'
import {
  createAuthenticatedClient,
  missingVariable,
  parseCloudTimestamp,
  SIGN_IN_CANCELLED,
  SignInKind,
  untilAborted,
  type KyInstance,
  type CloudProvider,
  type CloudProviderPlugin
} from '@sozos/cloud'

export { SIGN_IN_RELAY_PAGE, openSignInRelay } from './relay'

const GRAPH_BASE = 'https://graph.microsoft.com/v1.0'

interface OneDriveConfig {
  clientId: string
  redirectUri?: string
  fetch?: typeof globalThis.fetch
}

interface DriveItem {
  remoteItem?: unknown
  id: string
  name: string
  parentReference?: { id?: string; path?: string; driveId?: string }
  file?: { mimeType?: string; hashes?: Record<string, string> }
  /** A OneNote notebook is a package: it has neither a file nor a folder facet. */
  package?: { type?: string }
  folder?: { childCount?: number }
  eTag?: string
  size?: number
  lastModifiedDateTime?: string
  '@microsoft.graph.downloadUrl'?: string
  '@odata.nextLink'?: string
}

interface DriveItemResponse {
  value: DriveItem[]
  '@odata.nextLink'?: string
}

interface TokenResponse {
  access_token: string
  refresh_token?: string
  expires_in: number
  scope?: string
  token_type?: string
}

function isFolder(
  item: DriveItem
): item is DriveItem & { folder: NonNullable<DriveItem['folder']> } {
  return item.folder !== undefined
}

/**
 * A package is a collection Graph will not hand over as bytes.
 *
 * OneNote is the only package type today, and Microsoft's answer for it is the
 * OneNote API (pages as HTML), with no faithful export, so this source reports
 * the package.
 */
function isUnreadablePackage(item: DriveItem): boolean {
  return item.package !== undefined && !isFolder(item)
}

/**
 * MSAL's code for "a popup is already open". When no live attempt exists, the popup
 * it refers to is gone and the flag is stale.
 */
function isInteractionInProgress(cause: unknown): boolean {
  if (!cause || typeof cause !== 'object') return false
  const { errorCode, message } = cause as {
    errorCode?: unknown
    message?: unknown
  }
  if (errorCode === 'interaction_in_progress') return true
  return typeof message === 'string' && /interaction_in_progress/i.test(message)
}

/**
 * MSAL records "an interaction is in progress" in the tab's storage, not in the
 * client object: a fresh client reads the same flag back and refuses to open a
 * popup. The popup that flag refers to is gone, because no live attempt exists, so
 * the reset is to remove the flag before trying again.
 *
 * Only the interaction flag is removed. Accounts and tokens in the same storage
 * are what makes a reload silent, and none of them cause the refusal.
 */
export const MSAL_INTERACTION_KEY = 'msal.interaction.status'
/** Prefix of MSAL's keys, which hold the account cache and not the app's session. */
const MSAL_KEY_PREFIX = 'msal'
/** MSAL's list of cached accounts, which carries no client id of its own. */
const MSAL_ACCOUNT_KEYS = 'msal.account.keys'

export function forgetMsalInteraction(
  store: Storage | undefined = safeSessionStorage()
): void {
  try {
    store?.removeItem(MSAL_INTERACTION_KEY)
  } catch {
    // Blocked storage: there is nothing to clear, and the retry reports the truth.
  }
}

/**
 * Remove MSAL's cached accounts, tokens and flags.
 *
 * Used by Disconnect: the app's session store is cleared separately, and if this
 * cache survived, the next "Connect" would restore the account without asking.
 */
export function forgetMsalCache(
  store: Storage | undefined = safeSessionStorage(),
  clientId?: string
): void {
  try {
    if (!store) return
    const keys: string[] = []
    for (let index = 0; index < store.length; index++) {
      const key = store.key(index)
      if (key) keys.push(key)
    }
    // MSAL keys carry the client id, so a disconnect clears this app's tokens and
    // leaves another connection's alone. The index and an account's own record carry
    // no client id and are handled below.
    const owned = (key: string) =>
      key === MSAL_KEY_PREFIX ||
      (key.startsWith(`${MSAL_KEY_PREFIX}.`) &&
        (clientId === undefined || key.includes(clientId)))
    const doomed = new Set(keys.filter(owned))
    const dropAdvertisement = (): void => {
      const advertised = store.getItem(MSAL_ACCOUNT_KEYS)
      if (clientId === undefined) {
        doomed.add(MSAL_ACCOUNT_KEYS)
        return
      }
      if (!advertised) return
      const listed: unknown = JSON.parse(advertised)
      if (!Array.isArray(listed))
        throw new Error('MSAL account advertisement is not a list')
      // The advertisement lists every account the tab has, including one another
      // connection still holds. An entry goes only when nothing keyed by it survives:
      // two connections can hold one Microsoft account, and the account's own record,
      // keyed without a client id, is shared between them.
      // A connection's own key starts with its client id; an account's record starts
      // with the account id, so it never counts as a reason to keep the entry.
      const survives = (id: string) =>
        keys.some(
          (key) =>
            !doomed.has(key) &&
            key !== MSAL_ACCOUNT_KEYS &&
            key.startsWith(`${MSAL_KEY_PREFIX}.`) &&
            !key.startsWith(`${MSAL_KEY_PREFIX}.${id}`) &&
            key.includes(id)
        )
      const removed = (id: string) =>
        !survives(id) && [...doomed].some((key) => key.includes(id))
      const kept = listed.filter((id) => typeof id !== 'string' || !removed(id))
      for (const id of listed)
        if (typeof id === 'string' && removed(id))
          for (const key of keys)
            if (
              !doomed.has(key) &&
              key.startsWith(`${MSAL_KEY_PREFIX}.`) &&
              key.includes(id)
            )
              doomed.add(key)
      if (kept.length === 0) doomed.add(MSAL_ACCOUNT_KEYS)
      else store.setItem(MSAL_ACCOUNT_KEYS, JSON.stringify(kept))
    }
    // The removal comes first: a cache that cannot be rewritten is still a cache that
    // must not outlive the disconnect.
    try {
      dropAdvertisement()
    } catch {
      // The index cannot be read, so it cannot be pruned. Another connection's entries
      // are what it would be advertising, and they are still there.
      const otherConnection = keys.some(
        (key) =>
          !doomed.has(key) &&
          key !== MSAL_ACCOUNT_KEYS &&
          key.startsWith(`${MSAL_KEY_PREFIX}.`)
      )
      if (!otherConnection) doomed.add(MSAL_ACCOUNT_KEYS)
    }
    for (const key of doomed) store.removeItem(key)
  } catch {
    // Blocked storage: nothing was kept, so nothing lingers.
  }
}

function safeSessionStorage(): Storage | undefined {
  try {
    return globalThis.sessionStorage ?? undefined
  } catch {
    return undefined
  }
}

const STALE_INTERACTION = new Error(
  'Microsoft is still finishing an earlier sign-in. Close any Microsoft sign-in window that is open, then connect again.'
)

/**
 * Keeps what the person can act on and drops the library's vocabulary.
 *
 * Only MSAL's own errors carry `errorCode`; anything else here was thrown by
 * this provider and already says something worth showing, so it passes through.
 */
function signInFailure(cause: unknown): Error {
  const { errorCode, message } = (cause ?? {}) as {
    errorCode?: string
    message?: string
  }
  const text = typeof message === 'string' ? message : ''
  if (errorCode === undefined)
    return cause instanceof Error ? cause : new Error(text)
  // The reason, kept beside the sentence a person reads: an error code nobody
  // can see is an error nobody can report.
  log.warn('sign-in failed: {code}', {
    code: String(errorCode),
    detail: text.slice(0, 200)
  })
  if (/popup_window_error|user_cancel/i.test(`${errorCode} ${text}`))
    return new Error(
      'The Microsoft sign-in window closed before it finished. Try connecting again.'
    )
  if (/network|endpoint|fetch/i.test(`${errorCode} ${text}`))
    return new Error(
      'Microsoft’s sign-in service could not be reached. Check your connection and try again.'
    )
  return new Error(
    'OneDrive couldn’t complete the sign-in. Try connecting again.'
  )
}

export class OneDriveProvider implements CloudProvider {
  readonly name = 'onedrive'
  readonly capabilities: ProviderCapabilities = {
    // A download URL answers Range, so review reads a sample.
    supportsRangeRequests: true
  }

  #clientId: string
  #redirectUri: string
  #session: AuthSession | null = null
  #client: KyInstance
  #fetchFn: typeof globalThis.fetch
  #msal: Promise<PublicClientApplication> | null = null
  #msalReady = false
  #msalAccount: AccountInfo | null = null
  /** In flight while a restored session looks for its cached MSAL account. */
  #accountRestore: Promise<void> | null = null
  /** The last cache failure, so a retry does not report the same news twice. */
  #cacheFailure: string | null = null
  #homeRoot: { token: string; id: string } | null = null
  #signIn: Promise<AuthSession> | null = null
  /** Bumped when a sign-in is cancelled, so a late answer is not a connection. */
  #signInEpoch = 0
  /** Bumped whenever the session is replaced or cleared. */
  #sessionEpoch = 0

  constructor(config: OneDriveConfig) {
    this.#clientId = config.clientId
    this.#fetchFn = config.fetch ?? globalThis.fetch.bind(globalThis)
    const origin =
      typeof globalThis !== 'undefined' && 'location' in globalThis
        ? ((globalThis as unknown as { location?: { origin?: string } })
            .location?.origin ?? '')
        : ''
    this.#redirectUri = config.redirectUri ?? `${origin}/redirect.html`
    this.#client = createAuthenticatedClient({
      provider: 'onedrive',
      ...(config.fetch ? { fetch: config.fetch } : {}),
      getAccessToken: () => this.#session?.accessToken,
      onUnauthorized: async () => {
        const session = await this.refreshAuth()
        return session.accessToken
      }
    })
  }

  /** MSAL's cached account renews an expired access token without a popup. */
  readonly renewsFromCache = true

  /** Disconnect: the session, the home root and MSAL's cache are all cleared. */
  disconnect(): void {
    this.#sessionEpoch += 1
    this.#msalAccount = null
    this.#sessionAccountId = null
    this.#homeRoot = null
    this.#session = null
    forgetMsalCache(safeSessionStorage(), this.#clientId)
  }

  restoreSession(session: AuthSession): void {
    this.#sessionEpoch += 1
    this.#msalAccount = null
    // A session handed in names no account; the one an earlier sign-in named belongs to
    // a session this call replaced.
    this.#sessionAccountId = null
    this.#session = session
    this.#homeRoot = null
    // MSAL's cached account is what makes a reload silent; without it the
    // refreshed access token would need a popup the person never asked for.
    this.#accountRestore = this.#restoreCachedAccount()
  }

  async #homeRootId(): Promise<string> {
    const token = this.#session?.accessToken
    if (!token) throw new Error('OneDrive root could not be verified')
    if (this.#homeRoot?.token === token) return this.#homeRoot.id
    const response = await this.#client.get(
      `${GRAPH_BASE}/me/drive/root?$select=id,folder,parentReference,remoteItem`
    )
    if (!response.ok) throw new Error('OneDrive root could not be verified')
    const root = await response.json<DriveItem>()
    if (
      !root.id ||
      !root.folder ||
      root.remoteItem !== undefined ||
      !root.parentReference?.driveId
    )
      throw new Error('OneDrive root could not be verified')
    this.#homeRoot = { token, id: root.id }
    return root.id
  }

  /**
   * The relay page's address, at the root of the document's own origin.
   *
   * The page is opened from the document, so the origin MSAL accepts it from is
   * the document's: a redirect somewhere else cannot move it, and a relative
   * `redirectUri` has no origin at all to climb from. Without a document — no
   * page to serve from, as a custom scheme or an `about:` document has none —
   * the redirect's origin stands in for a caller that has one, and when neither
   * offers a page the refusal is named rather than a parse error out of a URL
   * constructor.
   *
   * An opaque document with an absolute `redirectUri` is the one mixed case left:
   * it names the redirect's origin, and MSAL refuses that page for not being the
   * document's (`popup_relay_cross_origin`) — its own check, with its own name,
   * rather than a second opinion here about which of the two is the mistake.
   */
  #relayUri(): string {
    const page = globalThis.location?.origin
    if (page && page !== 'null') return new URL(SIGN_IN_RELAY_PAGE, page).href
    let redirect: URL | null = null
    try {
      // The document's own address is the base: a made-up one would name a host
      // nothing runs on and hide the refusal below.
      redirect = new URL(this.#redirectUri, globalThis.location?.href)
    } catch {
      // An opaque base cannot resolve a relative redirect; the refusal says so.
    }
    if (!redirect || redirect.origin === 'null')
      throw new Error(
        'OneDrive sign-in needs a page origin to relay through, and none is available here.'
      )
    return new URL(SIGN_IN_RELAY_PAGE, redirect.origin).href
  }

  async #browserClient(): Promise<PublicClientApplication> {
    if (!this.#msal) {
      const client = new PublicClientApplication({
        auth: {
          clientId: this.#clientId,
          authority: MS_AUTHORITY,
          redirectUri: this.#redirectUri,
          // The popup is Microsoft's, and this app is served with COOP, which
          // forbids reading whether that window is still open: MSAL then waits
          // out its timeout for a window somebody already closed. Relay opens
          // the popup from a page of this origin, which may look.
          popupRelayUri: this.#relayUri(),
          popupRelayProtocolVersion: 2
        },
        // MSAL's own cache, held for the tab: a reload then renews from the
        // cached account, and no popup opens.
        cache: { cacheLocation: 'sessionStorage' }
      })
      this.#msal = client
        .initialize()
        .then(() => {
          this.#msalReady = true
          return client
        })
        .catch((cause: unknown) => {
          this.#msal = null
          throw cause
        })
    }
    return this.#msal
  }

  /**
   * The MSAL identity this session belongs to, learned from the answer that made it.
   *
   * A restored session carries no identity, so a cached account cannot be matched
   * against it; the session's own refresh path is used instead of adopting one.
   */
  #sessionAccountId: string | null = null

  #sessionFrom(result: AuthenticationResult): AuthSession {
    const expiry = result.expiresOn?.getTime()
    if (
      !result.accessToken ||
      !result.account?.homeAccountId ||
      !Number.isFinite(expiry) ||
      !result.scopes.includes('Files.Read') ||
      !result.scopes.includes('User.Read')
    )
      throw new Error(
        'OneDrive couldn’t confirm your read-only connection. Reconnect OneDrive.'
      )
    this.#sessionAccountId = result.account.homeAccountId
    return {
      accessToken: result.accessToken,
      expiresAt: expiry!,
      scopes: result.scopes
    }
  }

  preparePopupAuth(): void | Promise<void> {
    if (this.#msalReady) return
    return this.#browserClient().then(() => {})
  }

  /**
   * Signs in once, even when asked twice.
   *
   * Two presses of Connect, or a press racing a `preparePopupAuth()`, would
   * otherwise open two popups, and the second is the one MSAL reports as
   * `interaction_in_progress`. Sharing the promise makes a double press harmless.
   */
  authenticate(signal?: AbortSignal): Promise<AuthSession> {
    const epoch = this.#signInEpoch
    if (!this.#signIn) {
      // The attempt clears this only while it is still the shared one: a
      // cancelled attempt can settle after the next press has started its own,
      // and clearing then would leave that press undeduplicated.
      const attempt = this.#signInOnce(epoch).finally(() => {
        if (this.#signIn === attempt) this.#signIn = null
      })
      this.#signIn = attempt
    }
    const shared = this.#signIn
    if (!signal) return shared
    return untilAborted(shared, signal).catch(async (cause: unknown) => {
      // A cancelled sign-in is not a failed one, and MSAL keeps the interaction
      // it thinks is running: left there, the next Connect becomes a second step
      // the person never asked for. The epoch makes the abandoned attempt, which
      // MSAL may still answer, drop its result instead of connecting them.
      if (cause instanceof Error && cause.message === SIGN_IN_CANCELLED) {
        this.#signInEpoch++
        // The abandoned attempt may never answer, so the next press starts its own
        // rather than waiting on one nobody is watching.
        this.#signIn = null
        await this.#forgetInteraction().catch(() => {})
      }
      throw cause
    })
  }

  async #signInOnce(epoch: number): Promise<AuthSession> {
    try {
      return await this.#requestSignIn(epoch)
    } catch (cause) {
      // An attempt somebody cancelled is not a stale interaction: recovery here
      // would discard the client a live attempt is using, clear the flag its
      // open window owns, and open a window nobody asked for.
      if (epoch !== this.#signInEpoch)
        throw new Error(SIGN_IN_CANCELLED, { cause })
      // Reaching here with `interaction_in_progress` means no live attempt exists:
      // a live one would have been returned above. The flag is therefore a leftover
      // from a popup this page lost track of (a closed window, a reload mid-redirect),
      // and MSAL refuses every future attempt until it is cleared.
      if (!isInteractionInProgress(cause)) throw signInFailure(cause)
      await this.#forgetInteraction()
      try {
        return await this.#requestSignIn(epoch)
      } catch (retried) {
        throw isInteractionInProgress(retried)
          ? STALE_INTERACTION
          : signInFailure(retried)
      }
    }
  }

  async #requestSignIn(epoch: number): Promise<AuthSession> {
    const client = await this.#browserClient()
    const result = await client.loginPopup({
      scopes: ['Files.Read', 'User.Read'],
      redirectUri: this.#redirectUri
    })
    // Answered after the person cancelled it: the window they closed is not a
    // connection they made.
    if (epoch !== this.#signInEpoch) throw new Error(SIGN_IN_CANCELLED)
    const session = this.#sessionFrom(result)
    this.#msalAccount = result.account
    this.#session = session
    return session
  }

  /** Drops the client and the stale interaction flag it would read back. */
  async #forgetInteraction(): Promise<void> {
    this.#msal = null
    this.#msalReady = false
    forgetMsalInteraction()
    await this.#browserClient()
  }

  async *searchFiles(
    query: string,
    signal?: AbortSignal
  ): AsyncIterable<FileResource> {
    if (!query.trim()) return
    if (!this.#session)
      throw new Error('Not authenticated — call authenticate() first')
    const escaped = query.trim().replace(/'/g, "''")
    let url: string | null =
      `${GRAPH_BASE}/me/drive/root/search(q='${encodeURIComponent(escaped)}')`
    const pages = new Set<string>()
    const ids = new Set<string>()
    // Hits in one folder resolve that folder once between them.
    const folders = new Map<string, AncestryRow>()
    while (url) {
      if (signal?.aborted) return
      if (!url.startsWith(`${GRAPH_BASE}/me/drive/root/search(`))
        throw new Error('OneDrive search returned an untrusted page URL')
      if (pages.has(url))
        throw new Error('OneDrive search cursor did not advance')
      pages.add(url)
      // One page at a time: the next request carries the cursor this page returned.
      // oxlint-disable-next-line no-await-in-loop
      const response = await this.#client.get(url, {
        ...(signal ? { signal } : {})
      })
      if (!response.ok)
        throw new Error(`OneDrive search failed: ${response.status}`)
      // oxlint-disable-next-line no-await-in-loop
      const data = (await response.json()) as DriveItemResponse
      if (!Array.isArray(data.value))
        throw new Error('Invalid OneDrive search results')
      for (const item of data.value) {
        if (signal?.aborted) return
        if (item.remoteItem !== undefined) continue
        if (!item.id || ids.has(item.id))
          throw new Error('Duplicate or invalid OneDrive search result')
        ids.add(item.id)
        if (item.folder || isUnreadablePackage(item)) continue
        // oxlint-disable-next-line no-await-in-loop
        const resolved = await this.#describe(item.id, '', 'root', folders)
        if (resolved.id !== item.id)
          throw new Error('OneDrive search identity changed')
        if (signal?.aborted) return
        yield resolved
      }
      url = data['@odata.nextLink'] ?? null
    }
  }

  async *listFolder(
    folderId: string,
    relativeDirectory = '',
    onUnsupported?: (message: string) => void
  ): AsyncIterable<ResourceEntry> {
    const ids = new Set<string>()
    const paths = new Set<string>()
    if (!this.#session) {
      throw new Error('Not authenticated — call authenticate() first')
    }
    // Every child of the root is checked against the root's own id, so it is read once
    // before the walk rather than per child.
    const rootId = folderId === 'root' ? await this.#homeRootId() : null

    let url: string | null = `${GRAPH_BASE}/me/drive/items/${folderId}/children`
    // A page link is an address this client will send its bearer token to, so it
    // is only followed inside Graph. The search walk says the same thing; a
    // listing that skipped it would hand the session to whatever answered.
    const pages = new Set<string>()

    while (url) {
      if (!url.startsWith(`${GRAPH_BASE}/me/drive/`))
        throw new Error('OneDrive listing returned an untrusted page URL')
      // A repeated link is a listing that never ends: same guard, same reason.
      if (pages.has(url))
        throw new Error('OneDrive listing cursor did not advance')
      pages.add(url)
      // oxlint-disable-next-line no-await-in-loop
      const response = await this.#client.get(url)
      // oxlint-disable-next-line no-await-in-loop
      if (!response.ok) {
        // oxlint-disable-next-line no-await-in-loop
        const detail = await response.text()
        throw new Error(
          `OneDrive listFolder failed: ${response.status} ${detail}`
        )
      }

      // oxlint-disable-next-line no-await-in-loop
      const data = (await response.json()) as DriveItemResponse

      for (const item of data.value) {
        // Remote references (including Personal Vault) are outside this drive's
        // supported selection scope. Do not treat them as incomplete local listings.
        if (item.remoteItem !== undefined) continue
        if (isUnreadablePackage(item)) {
          onUnsupported?.(
            `${JSON.stringify(item.name)} was skipped: a OneNote notebook cannot be downloaded from OneDrive, and Microsoft Graph offers no export for it.`
          )
          continue
        }
        const child = this.#mapDriveItem(item, relativeDirectory)
        if (rootId !== null) {
          // A child of the root reports the root's real item id, and a missing parent is
          // already refused by the mapping. Anything else is a listing the answer does
          // not support.
          if (child.parentId !== rootId || child.id === rootId)
            throw new Error('OneDrive root listing has an unexpected parent')
          child.parentId = 'root'
        }
        yield checkListingChild(child, folderId, ids, paths)
      }

      url = data['@odata.nextLink'] ?? null
    }
  }

  async describe(root: string): Promise<EndpointBinding> {
    const get = async (path: string) => {
      const response = await this.#client.get(`${GRAPH_BASE}${path}`)
      if (!response.ok)
        throw new Error(
          'OneDrive couldn’t confirm which account is connected. Reconnect with read-only file access.'
        )
      return response.json<DriveItem>()
    }
    const principal = await get('/me?$select=id')
    // GET /me/drive can auto-provision a drive. This observes an existing root
    // item, using its explicit driveId (never owner/email labels).
    const home = await get(
      '/me/drive/root?$select=id,folder,parentReference,remoteItem'
    )
    const driveId = home.parentReference?.driveId
    const selected =
      root === 'root' || root === home.id
        ? home
        : await get(
            `/me/drive/items/${encodeURIComponent(root)}?$select=id,folder,parentReference,remoteItem`
          )
    if (
      !principal.id ||
      !home.id ||
      !home.folder ||
      home.remoteItem !== undefined ||
      !driveId ||
      !selected.id ||
      !selected.folder ||
      selected.remoteItem !== undefined ||
      selected.parentReference?.driveId !== driveId
    )
      throw new Error(
        'OneDrive principal, drive or selected folder evidence is missing or mismatched'
      )
    const binding = {
      adapter: this.name,
      deployment: GRAPH_BASE,
      principal: principal.id,
      namespace: driveId,
      root: selected.id
    }
    if (!validBinding(binding))
      throw new Error('OneDrive authenticated binding is malformed')
    return binding
  }

  async readFile(
    fileId: string,
    range?: { start: number; end: number },
    signal?: AbortSignal,
    expected?: ReadFileExpectation
  ): Promise<ReadableStream<Uint8Array>> {
    if (!this.#session) {
      throw new Error('Not authenticated — call authenticate() first')
    }

    const metaResponse = await this.#client.get(
      `${GRAPH_BASE}/me/drive/items/${fileId}`,
      { ...(signal ? { signal } : {}) }
    )
    if (!metaResponse.ok) {
      throw new Error(
        `OneDrive getMetadata failed: ${metaResponse.status} ${await metaResponse.text()}`
      )
    }

    const meta = (await metaResponse.json()) as DriveItem
    // This read already asks Graph what the item is, so it can also ask whether
    // it is still the document the review measured. A same-size edit between the
    // check and the read would otherwise copy bytes nobody reviewed.
    if (
      expected?.revision !== undefined &&
      meta.eTag !== undefined &&
      meta.eTag !== expected.revision
    )
      throw new Error('Source file changed since review')
    const downloadUrl = meta['@microsoft.graph.downloadUrl']
    if (!downloadUrl) {
      throw new Error(`No download URL available for item ${fileId}`)
    }

    const headers: Record<string, string> = {}
    if (range) {
      headers['Range'] = `bytes=${range.start}-${range.end}`
    }

    const response = await this.#fetchFn(downloadUrl, {
      headers,
      ...(signal ? { signal } : {})
    })
    if (!response.ok) {
      throw new Error(
        `OneDrive download failed: ${response.status} ${await response.text()}`
      )
    }

    const body = response.body
    if (!body) {
      throw new Error('No response body for download')
    }

    return body as ReadableStream<Uint8Array>
  }

  async getMetadata(
    fileId: string,
    relativeDirectory = '',
    selectedRootId?: string
  ): Promise<FileResource> {
    return this.#describe(fileId, relativeDirectory, selectedRootId, new Map())
  }

  /**
   * Describes one file, resolving its ancestry against the folder answers in `folders`.
   *
   * A search describes many files that share folders, and a walk remembers the folders it
   * has already verified, so a search passes one map for all of its hits.
   */
  async #describe(
    fileId: string,
    relativeDirectory: string,
    selectedRootId: string | undefined,
    folders: Map<string, AncestryRow>
  ): Promise<FileResource> {
    if (!this.#session) {
      throw new Error('Not authenticated — call authenticate() first')
    }

    const response = await this.#client.get(
      `${GRAPH_BASE}/me/drive/items/${fileId}`
    )
    if (!response.ok) {
      throw new Error(
        `OneDrive getMetadata failed: ${response.status} ${await response.text()}`
      )
    }

    const item = (await response.json()) as DriveItem

    if (isFolder(item)) {
      throw new Error(`Item ${fileId} is a folder, not a file`)
    }
    if (isUnreadablePackage(item))
      throw new Error(
        'OneNote notebooks cannot be downloaded from OneDrive and have no export'
      )

    if (item.remoteItem !== undefined)
      throw new Error('Unsupported OneDrive remote namespace item')
    // An item with no parent in the answer cannot be placed. Saying so here names the
    // file; an empty parent travels into the ancestor walk and returns as a cycle,
    // which is a different complaint about a different thing.
    if (!item.parentReference?.id)
      throw new Error('OneDrive item has no parent in the response')
    const file = this.#mapDriveItem(item, relativeDirectory) as FileResource
    if (selectedRootId !== undefined) {
      const homeId =
        selectedRootId === 'root' && file.parentId !== 'root'
          ? await this.#homeRootId()
          : null
      const normalizeParent = (id: string) =>
        homeId && id === homeId ? 'root' : id
      file.parentId = normalizeParent(file.parentId)
      file.path = await currentAncestorPath(
        file,
        selectedRootId,
        async (id) => {
          const row = await this.#folderRow(id, folders)
          return { ...row, parentId: normalizeParent(row.parentId) }
        }
      )
    }
    return file
  }

  async #folderRow(
    id: string,
    folders: Map<string, AncestryRow>
  ): Promise<AncestryRow> {
    const known = folders.get(id)
    if (known) return known
    const answer = await this.#client.get(
      `${GRAPH_BASE}/me/drive/items/${encodeURIComponent(id)}?$select=id,name,folder,parentReference,remoteItem`
    )
    if (!answer.ok) throw new Error('OneDrive ancestry could not be verified')
    const folder = await answer.json<DriveItem>()
    if (!folder.folder || folder.remoteItem !== undefined)
      throw new Error('OneDrive ancestry is not a supported folder')
    const row = {
      id: folder.id,
      name: folder.name,
      parentId: folder.parentReference?.id ?? ''
    }
    folders.set(id, row)
    return row
  }

  async #restoreCachedAccount(): Promise<void> {
    const epoch = this.#sessionEpoch
    try {
      const client = await this.#browserClient()
      const accounts = client.getAllAccounts()
      if (epoch !== this.#sessionEpoch) return
      this.#cacheFailure = null
      // A session names its account from the answer that made it. Without one, the
      // cache is the tab's own history rather than this session's, so it is adopted only
      // when the session has no token of its own to renew with.
      const known = this.#sessionAccountId
      if (known) {
        const own = accounts.find((entry) => entry.homeAccountId === known)
        if (own) {
          this.#msalAccount = own
          log.info(
            'renewing from the cached account this session names: {accounts} cached',
            {
              accounts: accounts.length,
              matched: 'session'
            }
          )
        } else
          log.debug(
            'the cached accounts name no session account: {accounts} cached',
            {
              accounts: accounts.length,
              matched: 'none'
            }
          )
      } else if (!this.#session?.refreshToken && accounts.length === 1) {
        this.#msalAccount = accounts[0]!
        log.info('renewing from the only cached account: {accounts} cached', {
          accounts: accounts.length,
          matched: 'only'
        })
      } else
        log.debug(
          'no cached account was adopted: {accounts} cached, refreshable: {refreshable}',
          {
            accounts: accounts.length,
            refreshable: Boolean(this.#session?.refreshToken)
          }
        )
    } catch (cause) {
      // No usable cache: the session's own token is the only one available. That
      // is why a reload asks for a sign-in it did not ask for yesterday. A retry
      // that fails the same way is the same news, so only the first says it.
      const message = messageOf(cause)
      if (this.#cacheFailure === message)
        log.debug('the cached account still could not be read: {message}', {
          message
        })
      else {
        this.#cacheFailure = message
        log.warning(
          'the cached OneDrive account could not be read: {message}',
          {
            message
          }
        )
      }
    }
  }

  async refreshAuth(): Promise<AuthSession> {
    await this.#accountRestore
    // A disconnected provider has no session for an account to belong to.
    if (!this.#msalAccount && this.#session) await this.#restoreCachedAccount()
    if (this.#msalAccount) {
      const account = this.#msalAccount
      let result: AuthenticationResult
      try {
        result = await (
          await this.#browserClient()
        ).acquireTokenSilent({
          account,
          scopes: ['Files.Read', 'User.Read']
        })
      } catch {
        throw new Error(
          'Your OneDrive access expired. Reconnect OneDrive to continue.'
        )
      }
      if (
        this.#msalAccount !== account ||
        result.account.homeAccountId !== account.homeAccountId
      )
        throw new Error(
          'Your OneDrive account changed. Reconnect OneDrive before continuing.'
        )
      const session = this.#sessionFrom(result)
      this.#sessionEpoch += 1
      this.#session = session
      return session
    }
    if (!this.#session?.refreshToken) {
      throw new Error(
        'Your OneDrive access expired. Reconnect OneDrive to continue.'
      )
    }

    const params = new URLSearchParams({
      client_id: this.#clientId,
      grant_type: 'refresh_token',
      refresh_token: this.#session.refreshToken,
      scope: 'Files.Read User.Read offline_access'
    })

    const response = await this.#fetchFn(`${MS_AUTHORITY}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString()
    })

    if (!response.ok) {
      throw new Error(
        `Token refresh failed: ${response.status} ${await response.text()}`
      )
    }

    const data = (await response.json()) as TokenResponse
    const session: AuthSession = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? this.#session.refreshToken,
      expiresAt: Date.now() + data.expires_in * 1000,
      scopes: data.scope?.split(' ') ?? this.#session.scopes
    }

    this.#session = session
    return session
  }

  #mapDriveItem(item: DriveItem, relativeDirectory = ''): ResourceEntry {
    if (item.remoteItem !== undefined)
      throw new Error('Unsupported OneDrive remote namespace item')
    const parentId = item.parentReference?.id
    if (!parentId)
      throw new Error('OneDrive item has no parent in the response')
    const path = reviewedChildPath(relativeDirectory, item.name)

    if (isFolder(item)) {
      const folder: FolderResource = {
        id: item.id,
        name: item.name,
        path,
        parentId,
        ...(item.folder.childCount === undefined
          ? {}
          : { childCount: item.folder.childCount })
      }
      return folder
    }

    const file: FileResource = {
      id: item.id,
      name: item.name,
      path,
      size: (item.size ?? 0) as ByteSize,
      modifiedTime: parseCloudTimestamp(item.lastModifiedDateTime),
      mimeType: item.file?.mimeType || null,
      ...(item.file?.hashes?.sha1Hash === undefined &&
      item.file?.hashes?.quickXorHash === undefined
        ? {}
        : {
            hash: item.file?.hashes?.sha1Hash ?? item.file?.hashes?.quickXorHash
          }),
      checksums: [
        ...(item.file?.hashes?.sha1Hash === undefined
          ? []
          : [
              {
                algorithm: 'sha1',
                value: item.file.hashes.sha1Hash,
                encoding: 'hex' as const
              }
            ]),
        ...(item.file?.hashes?.quickXorHash === undefined
          ? []
          : [
              {
                algorithm: 'quickxor',
                value: item.file.hashes.quickXorHash,
                encoding: 'base64' as const
              }
            ])
      ],
      ...(item.eTag === undefined ? {} : { revision: item.eTag }),
      parentId
    }
    return file
  }
}

export const onedrivePlugin: CloudProviderPlugin = {
  name: 'onedrive',
  label: 'OneDrive',
  signIn: () => ({ kind: SignInKind.Popup }),
  // OneDrive returns through the popup shim, which is a page of its own.
  configure: (host) => {
    const clientId = host.variable('VITE_ONEDRIVE_CLIENT_ID')
    if (!clientId)
      return { refusal: missingVariable('VITE_ONEDRIVE_CLIENT_ID') }
    return {
      config: { clientId, redirectUri: `${host.origin}/redirect.html` }
    }
  },
  create(config?: Record<string, unknown>): CloudProvider {
    const clientId = config?.clientId
    if (typeof clientId !== 'string' || !clientId) {
      throw new Error('onedrivePlugin requires a "clientId" in config')
    }
    return new OneDriveProvider({
      clientId,
      ...(typeof config?.redirectUri === 'string'
        ? { redirectUri: config.redirectUri }
        : {}),
      ...(typeof config?.fetch === 'function'
        ? { fetch: config.fetch as typeof globalThis.fetch }
        : {})
    })
  }
}
