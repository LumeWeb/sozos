import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder, type LogRecorder } from '@logtape/testing/recorder'
import { afterEach, expect, it, vi } from 'vitest'
import {
  OAuthCallbackResult,
  openOAuthPopup,
  relayOAuthCallback
} from '../oauth'

/** The identity a provider library states for itself. */
const POPUP = { name: 'dropbox', label: 'Dropbox' } as const
/** The providers this build can finish a sign-in for. */
const KNOWN = (name: string) => name === POPUP.name || name === 'onedrive'

const origin = 'https://app.example'
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  resetSync()
})

function collect(): LogRecorder {
  const logs = createLogRecorder()
  configureSync({
    sinks: { logs: logs.sink },
    loggers: [{ category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }]
  })
  return logs
}
function popup() {
  vi.useFakeTimers()
  const handle = { closed: false, close: vi.fn() }
  let listener!: (event: MessageEvent) => void
  const remove = vi.fn()
  vi.stubGlobal('location', { origin })
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.stubGlobal(
    'open',
    vi.fn(() => handle)
  )
  vi.stubGlobal(
    'addEventListener',
    vi.fn((_type, handler) => {
      listener = handler
    })
  )
  vi.stubGlobal('removeEventListener', remove)
  return {
    handle,
    remove,
    send(data: unknown, source: unknown = handle, sender = origin) {
      const event = new MessageEvent('message', { data, origin: sender })
      Object.defineProperty(event, 'source', { value: source })
      listener(event)
    }
  }
}
const valid = {
  type: 'dropbox-auth-callback',
  state: 'owned-state',
  code: 'owned-code'
}

const FAILURE = {
  cancelled: 'Sign-in cancelled',
  timeout: 'timed out',
  denied: 'authorization was denied or failed'
} as const

it('ignores replies with the wrong origin, source, provider, or state, then consumes the owned reply once', async () => {
  const p = popup()
  const result = openOAuthPopup(
    POPUP,
    'https://www.dropbox.com/oauth2/authorize',
    `${origin}/callback/dropbox`,
    'owned-state'
  )
  const observed = vi.fn()
  void result.then(observed)
  p.send(valid, p.handle, 'https://other.example')
  p.send(valid, {})
  p.send({ ...valid, type: 'onedrive-auth-callback' })
  p.send({ ...valid, state: 'other-state' })
  await Promise.resolve()
  expect(observed).not.toHaveBeenCalled()
  expect(p.handle.close).not.toHaveBeenCalled()
  p.send(valid)
  expect(await result).toBe('owned-code')
  p.send(valid)
  expect(p.handle.close).not.toHaveBeenCalled()
  expect(p.remove).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it.each([
  { code: '' },
  { code: 42 },
  { code: undefined },
  { code: 'code', error: 'access_denied' },
  { code: 'code', error: {} }
])(
  'rejects a malformed matching reply without leaving a timeout active: %j',
  async (fields) => {
    const p = popup()
    const result = openOAuthPopup(
      POPUP,
      'https://www.dropbox.com/oauth2/authorize',
      `${origin}/callback/dropbox`,
      'owned-state'
    )
    const observed = expect(result).rejects.toThrow(
      'Invalid Dropbox authorization response'
    )
    p.send({ type: valid.type, state: valid.state, ...fields })
    await observed
    expect(p.handle.close).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  }
)

it.each(['cancelled', 'timeout', 'denied'] as const)(
  'releases listeners and timers after %s without closing an isolated popup',
  async (reason) => {
    const p = popup()
    const controller = new AbortController()
    const result = openOAuthPopup(
      POPUP,
      'https://www.dropbox.com/oauth2/authorize',
      `${origin}/callback/dropbox`,
      'owned-state',
      controller.signal
    )
    const observed = expect(result).rejects.toThrow(FAILURE[reason])
    if (reason === 'cancelled') controller.abort()
    else if (reason === 'timeout') await vi.advanceTimersByTimeAsync(300000)
    else
      p.send({
        type: valid.type,
        state: valid.state,
        error: '<untrusted provider description>'
      })
    await observed
    expect(p.remove).toHaveBeenCalledOnce()
    expect(p.handle.close).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  }
)

it('does not read a COOP-isolated popup handle while waiting for a reply', async () => {
  const p = popup()
  const readClosed = vi.fn(() => false)
  Object.defineProperty(p.handle, 'closed', { get: readClosed })
  const result = openOAuthPopup(
    POPUP,
    'https://www.dropbox.com/oauth2/authorize',
    `${origin}/callback/dropbox`,
    'owned-state'
  )
  await vi.advanceTimersByTimeAsync(2_000)
  expect(readClosed).not.toHaveBeenCalled()
  p.send(valid)
  expect(await result).toBe('owned-code')
})

it('does not open a popup for a cross-origin callback or accept a blocked popup', async () => {
  popup()
  await expect(
    openOAuthPopup(
      POPUP,
      'https://www.dropbox.com/oauth2/authorize',
      'https://other.example/callback',
      'state'
    )
  ).rejects.toThrow('application origin')
  expect(globalThis.open).not.toHaveBeenCalled()
  vi.stubGlobal(
    'open',
    vi.fn(() => null)
  )
  await expect(
    openOAuthPopup(
      POPUP,
      'https://www.dropbox.com/oauth2/authorize',
      `${origin}/callback/dropbox`,
      'state'
    )
  ).rejects.toThrow('popup blocker')
  expect(vi.getTimerCount()).toBe(0)
})

function callback(query: string) {
  const postMessage = vi.fn()
  const replaceState = vi.fn()
  vi.stubGlobal('location', { href: `${origin}/callback/dropbox${query}` })
  vi.stubGlobal('history', { replaceState })
  vi.stubGlobal('opener', { postMessage, closed: false })
  vi.stubGlobal('BroadcastChannel', undefined)
  return { postMessage, replaceState }
}

it.each(['dropbox', 'onedrive'])(
  'relays only the %s code and state to its exact origin after scrubbing the URL',
  (provider) => {
    const c = callback(
      '?code=opaque-code&state=nonce&error_description=never-forward'
    )
    expect(relayOAuthCallback(provider, KNOWN)).toBe(
      OAuthCallbackResult.Returned
    )
    expect(c.replaceState).toHaveBeenCalledWith(null, '', '/callback/dropbox')
    expect(c.postMessage).toHaveBeenCalledWith(
      {
        type: `${provider}-auth-callback`,
        code: 'opaque-code',
        state: 'nonce'
      },
      origin
    )
    expect(c.replaceState.mock.invocationCallOrder[0]).toBeLessThan(
      c.postMessage.mock.invocationCallOrder[0]!
    )
  }
)

it.each([
  '?code=code',
  '?state=nonce',
  '?code=one&code=two&state=nonce',
  '?code=code&state=one&state=two',
  '?code=code&error=denied&state=nonce',
  '?error=a&error=b&state=nonce',
  '?code=code&state=nonce&access_token=secret',
  '?code=code&state=nonce&id_token=secret',
  '?code=code&state=nonce&code_verifier=secret',
  '?code=code&state=nonce#access_token=secret'
])('scrubs but does not relay invalid credentials: %s', (query) => {
  const c = callback(query)
  expect(relayOAuthCallback('dropbox', KNOWN)).toBe(OAuthCallbackResult.Invalid)
  expect(c.replaceState).toHaveBeenCalledOnce()
  expect(c.postMessage).not.toHaveBeenCalled()
})

it('receives a verified callback through the same-origin channel when COOP isolates the opener', async () => {
  class Channel {
    static instances = new Set<Channel>()
    onmessage: ((event: MessageEvent) => void) | null = null
    constructor(readonly name: string) {
      Channel.instances.add(this)
    }
    postMessage(data: unknown) {
      for (const peer of Channel.instances)
        if (peer !== this && peer.name === this.name)
          peer.onmessage?.({ data } as MessageEvent)
    }
    close() {
      Channel.instances.delete(this)
    }
  }
  const p = popup()
  vi.stubGlobal('BroadcastChannel', Channel)
  const pending = openOAuthPopup(
    POPUP,
    'https://www.dropbox.com/oauth2/authorize',
    `${origin}/callback/dropbox`,
    'owned-state'
  )
  const other = new Channel('sozos-oauth:dropbox:owned-state')
  other.postMessage({ ...valid, state: 'wrong-state' })
  other.postMessage({ ...valid, type: 'onedrive-auth-callback' })
  expect(p.remove).not.toHaveBeenCalled()
  other.close()
  const c = callback('?code=owned-code&state=owned-state')
  vi.stubGlobal('BroadcastChannel', Channel)
  vi.stubGlobal('opener', null)
  expect(relayOAuthCallback('dropbox', KNOWN)).toBe(
    OAuthCallbackResult.Returned
  )
  expect(await pending).toBe('owned-code')
  expect(c.postMessage).not.toHaveBeenCalled()
  expect(Channel.instances.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
  expect(p.remove).toHaveBeenCalledOnce()
})

it('refuses unknown providers, missing openers, and closed openers without forwarding a response', () => {
  const c = callback('?code=code&state=nonce')
  expect(relayOAuthCallback('unknown', KNOWN)).toBe(OAuthCallbackResult.Invalid)
  vi.stubGlobal('opener', null)
  expect(relayOAuthCallback('dropbox', KNOWN)).toBe(
    OAuthCallbackResult.MissingOpener
  )
  vi.stubGlobal('opener', { closed: true, postMessage: c.postMessage })
  expect(relayOAuthCallback('dropbox', KNOWN)).toBe(
    OAuthCallbackResult.MissingOpener
  )
  expect(c.postMessage).not.toHaveBeenCalled()
})

/**
 * A sign-in that does not open is the commonest failure in this flow, and the one
 * with no trace: the window never arrives, the promise rejects, the panel shows a
 * sentence, and nothing says the popup was blocked.
 */
it('records a blocked popup as a warning', async () => {
  const logs = collect()
  vi.stubGlobal('location', { origin })
  vi.stubGlobal(
    'open',
    vi.fn(() => null)
  )
  await expect(
    openOAuthPopup(
      POPUP,
      'https://auth.example/authorize',
      '/redirect.html',
      's'
    )
  ).rejects.toThrow('Check popup blocker')

  logs.assertLogged({
    category: 'sozos.cloud.auth',
    level: 'warning',
    message: /Dropbox/
  })
  expect(logs.records).toHaveLength(1)
})

it('records a denied authorization as a warning, without the code', async () => {
  const logs = collect()
  const { send } = popup()
  const signIn = openOAuthPopup(
    POPUP,
    'https://auth.example/authorize',
    '/redirect.html',
    'state-value'
  )
  send({ type: 'dropbox-auth-callback', state: 'state-value', error: 'denied' })
  await expect(signIn).rejects.toThrow('denied or failed')

  logs.assertLogged({
    category: 'sozos.cloud.auth',
    level: 'warning',
    message: /Dropbox/
  })
  // The window opening and then refusing: two lines, neither carrying the state.
  expect(logs.filter({ category: 'sozos.cloud.auth' })).toHaveLength(2)
  for (const record of logs.records)
    expect(record.message.join('')).not.toContain('state-value')
})
