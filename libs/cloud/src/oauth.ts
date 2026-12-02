/**
 * The plugin a popup sign-in belongs to: its name, which the channel and the
 * reply type are built from, and the word a person reads when the window cannot
 * open. A provider library states its own identity, so this file holds no list
 * of providers.
 */
import { getLogger } from '@logtape/logtape'
import { SIGN_IN_CANCELLED } from './abort'

export interface OAuthPopupIdentity {
  name: string
  label: string
}

/**
 * A sign-in is the part of connecting a person watches happen, and the part with
 * no trace when it quietly does not: a blocked window, a closed one, a denial and a
 * timeout all end in the same sentence on the panel.
 *
 * Nothing here is logged but the provider's label and which of those four it was —
 * the authorization URL carries a client id and a state, and the code is a credential.
 */
const log = getLogger(['sozos', 'cloud', 'auth'])
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max
function popupChannel(
  provider: string,
  state: string
): BroadcastChannel | null {
  if (typeof BroadcastChannel !== 'function') return null
  try {
    return new BroadcastChannel(`sozos-oauth:${provider}:${state}`)
  } catch {
    return null
  }
}

function reply(data: {
  code?: unknown
  error?: unknown
}): { code: string } | { error: string } | null {
  if (text(data.code, 8192) && data.error === undefined)
    return { code: data.code }
  if (text(data.error, 128) && data.code === undefined)
    return { error: data.error }
  return null
}

/** Accept a single reply only from the window opened for this transaction. */
export async function openOAuthPopup(
  identity: OAuthPopupIdentity,
  authUrl: string,
  redirectUri: string,
  state: string,
  signal?: AbortSignal
): Promise<string> {
  if (typeof globalThis.open !== 'function' || !globalThis.location?.origin)
    throw new Error('OAuth popup requires a browser environment')
  const origin = globalThis.location.origin
  const callback = new URL(redirectUri, origin)
  if (callback.origin !== origin || !text(state, 1024))
    throw new Error(
      'OAuth callback must use the application origin and a nonempty state'
    )
  if (signal?.aborted) throw new Error(SIGN_IN_CANCELLED)
  const opened = globalThis.open(
    authUrl,
    '_blank',
    'popup,width=600,height=700'
  )
  if (!opened) {
    log.warning('{provider} sign-in window was blocked', {
      provider: identity.label
    })
    throw new Error(
      `Failed to open ${identity.label} auth popup. Check popup blocker.`
    )
  }
  log.info('{provider} sign-in window opened', { provider: identity.label })
  const popup = opened
  const channel = popupChannel(identity.name, state)
  return new Promise<string>((resolve, reject) => {
    let settled = false
    function finish(result: Error | string) {
      if (settled) return
      settled = true
      globalThis.removeEventListener('message', onMessage)
      signal?.removeEventListener('abort', onAbort)
      channel?.close()
      clearTimeout(timeout)
      // COOP can isolate the popup handle. The callback closes its own window;
      // other outcomes leave the window for the person to close.
      if (result instanceof Error) reject(result)
      else resolve(result)
    }
    function onAbort() {
      log.info('{provider} sign-in was cancelled', { provider: identity.label })
      finish(new Error(SIGN_IN_CANCELLED))
    }
    function accept(data: unknown) {
      if (settled || typeof data !== 'object' || !data || Array.isArray(data))
        return
      const fields = data as Record<string, unknown>
      if (
        fields.type !== `${identity.name}-auth-callback` ||
        fields.state !== state
      )
        return
      const result = reply(fields)
      if (!result) {
        log.warning('{provider} sign-in answered with something unreadable', {
          provider: identity.label
        })
        finish(new Error(`Invalid ${identity.label} authorization response`))
      } else if ('error' in result) {
        log.warning('{provider} sign-in was denied or failed', {
          provider: identity.label
        })
        finish(
          new Error(`${identity.label} authorization was denied or failed`)
        )
      } else {
        log.info('{provider} sign-in returned a code', {
          provider: identity.label
        })
        finish(result.code)
      }
    }
    function onMessage(event: MessageEvent) {
      if (event.origin !== origin || event.source !== popup) return
      accept(event.data)
    }
    if (channel) channel.onmessage = (event) => accept(event.data)
    const timeout = setTimeout(() => {
      log.warning('{provider} sign-in timed out', { provider: identity.label })
      finish(new Error('Authentication timed out — no auth code received'))
    }, 300_000)
    globalThis.addEventListener('message', onMessage)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
  })
}

/** What the callback window could tell the tab that opened it. */
export enum OAuthCallbackResult {
  Returned = 'returned',
  Invalid = 'invalid',
  MissingOpener = 'missing-opener'
}

/**
 * Removes the callback URL's parameters before relaying an authorization code. No
 * token travels this way.
 *
 * `known` answers whether this build has a plugin by that name: the reply is only
 * relayed for a provider the app can finish a sign-in for.
 */
export function relayOAuthCallback(
  provider: unknown,
  known: (name: string) => boolean
): OAuthCallbackResult {
  const url = new URL(globalThis.location.href)
  globalThis.history.replaceState(null, '', url.pathname)
  if (!text(provider, 64) || !known(provider))
    return OAuthCallbackResult.Invalid
  const params = url.searchParams
  if (
    url.hash ||
    ['state', 'code', 'error'].some((key) => params.getAll(key).length > 1) ||
    ['access_token', 'id_token', 'code_verifier'].some((key) => params.has(key))
  )
    return OAuthCallbackResult.Invalid
  const state = params.get('state')
  if (!text(state, 1024)) return OAuthCallbackResult.Invalid
  const result = reply({
    code: params.get('code') ?? undefined,
    error: params.get('error') ?? undefined
  })
  if (!result) return OAuthCallbackResult.Invalid
  const message = { type: `${provider}-auth-callback`, state, ...result }
  let sent = false
  try {
    const opener = globalThis.opener as Window | null
    if (opener && !opener.closed && typeof opener.postMessage === 'function') {
      opener.postMessage(message, url.origin)
      sent = true
    }
  } catch {
    /* COOP may make the opener handle inaccessible. */
  }
  const channel = popupChannel(provider, state)
  if (channel) {
    try {
      channel.postMessage(message)
      sent = true
    } catch {
      /* The opener path may still have succeeded. */
    } finally {
      channel.close()
    }
  }
  return sent ? OAuthCallbackResult.Returned : OAuthCallbackResult.MissingOpener
}
