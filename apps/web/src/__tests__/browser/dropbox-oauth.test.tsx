/**
 * The initiating half of the Dropbox sign-in, in a real browser.
 *
 * Dropbox's consent screen is Dropbox's, and the token exchange needs a real
 * client. What this tab is responsible for is everything on either side of it:
 * the address it opens, and which replies it is willing to believe — and those
 * are checked here against the app as it is served.
 *
 * The popup itself is not followed. A browser spec has one page, so `open` is
 * answered with a handle that records the address the app asked for, and the
 * reply is relayed the way the callback page relays it: over the channel the two
 * windows share, which is the path that does not need the opener handle (COOP can
 * make that unreachable in a real popup).
 */
import { http, HttpResponse } from 'msw'
import { setupWorker } from 'msw/browser'
import { MemoryRouter } from 'react-router-dom'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import App from '@/App'
import { ThemeProvider } from '@/context/ThemeProvider'

/** The address the app asked the browser to open, and the handle it got back. */
const opened: { url: string | null; handle: Window | null } = {
  url: null,
  handle: null
}
/** Every exchange attempt, as the body it sent, in order. */
const exchanges: URLSearchParams[] = []

const dropboxHandlers = [
  http.post('https://api.dropboxapi.com/oauth2/token', async ({ request }) => {
    const body = new URLSearchParams(await request.text())
    exchanges.push(body)
    return HttpResponse.json({
      access_token: 'synthetic-dropbox-token',
      token_type: 'bearer',
      expires_in: 3600,
      scope: 'files.metadata.read files.content.read account_info.read'
    })
  }),
  http.post('https://api.dropboxapi.com/2/users/get_current_account', () =>
    HttpResponse.json({
      account_id: 'synthetic-dropbox-account',
      disabled: false,
      root_info: {
        '.tag': 'user',
        home_namespace_id: 'synthetic-home',
        root_namespace_id: 'synthetic-root'
      }
    })
  )
]

let restoreOpen: (() => void) | undefined

function stubPopup() {
  const original = window.open
  window.open = ((url: string) => {
    opened.url = String(url)
    // A handle that is real enough for the app and never a second window: a reply
    // is delivered to the tab as a message from it.
    const handle = {
      closed: false,
      postMessage: () => undefined
    } as unknown as Window
    opened.handle = handle
    return handle
  }) as typeof window.open
  restoreOpen = () => {
    window.open = original
  }
}

/**
 * The address the *user* would close: the app waits on a promise that only
 * settles when the popup answers or the person cancels. Nothing here settles it,
 * so the case that ends in "no answer" presses cancel, which is the app's own way
 * out of a window that never speaks.
 */

function answerGoogleSignIn() {
  ;(window as unknown as { google: unknown }).google = {
    accounts: {
      oauth2: {
        initTokenClient: (config: { callback(data: unknown): void }) => ({
          requestAccessToken: () =>
            config.callback({
              access_token: 'synthetic-browser',
              expires_in: 3600
            })
        })
      }
    }
  }
}

/** What the callback page sends its opener, once the popup comes back. */
function replyFromPopup(data: Record<string, unknown>) {
  const event = new MessageEvent('message', {
    origin: location.origin,
    data: { type: 'dropbox-auth-callback', ...data }
  })
  // The app accepts a window reply only from the window it opened.
  Object.defineProperty(event, 'source', { value: opened.handle })
  window.dispatchEvent(event)
}

/** The same message, from a window the app never opened. */
function replyFromElsewhere(data: Record<string, unknown>) {
  window.postMessage(
    { type: 'dropbox-auth-callback', ...data },
    location.origin
  )
}

/** The callback page's other path: the channel the two windows share, the one
 * that answers when the opener handle is unreachable. */
function replyOverChannel(data: Record<string, unknown>) {
  const channel = new BroadcastChannel(
    `sozos-oauth:dropbox:${String(data.state)}`
  )
  try {
    channel.postMessage({ type: 'dropbox-auth-callback', ...data })
  } finally {
    setTimeout(() => channel.close(), 1000)
  }
}

let pageWorker: ReturnType<typeof setupWorker>

beforeAll(async () => {
  pageWorker = setupWorker(...dropboxHandlers)
  await pageWorker.start({ onUnhandledRequest: 'bypass', quiet: true })
})

afterAll(() => pageWorker.stop())

beforeEach(() => {
  opened.url = null
  opened.handle = null
  exchanges.length = 0
  stubPopup()
  answerGoogleSignIn()
})

afterEach(() => {
  restoreOpen?.()
  restoreOpen = undefined
})

async function openConnect() {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/connect']}>
        <App />
      </MemoryRouter>
    </ThemeProvider>
  )
}

async function pressConnect() {
  const screen = await openConnect()
  const connect = page.getByRole('button', { name: 'Connect Dropbox' })
  await connect.click()
  await expect.poll(() => opened.url).not.toBeNull()
  return { screen, connect }
}

it('opens Dropbox with a PKCE challenge and a state this tab minted', async () => {
  const { screen } = await pressConnect()

  const consent = new URL(opened.url!)
  try {
    expect(consent.origin).toBe('https://www.dropbox.com')
    expect(consent.pathname).toBe('/oauth2/authorize')
    const params = consent.searchParams
    expect(params.get('response_type')).toBe('code')
    expect(params.get('client_id')).toBe('synthetic-dropbox-client')
    // The verifier never leaves this tab; the challenge is its SHA-256 in base64url.
    expect(params.get('code_challenge_method')).toBe('S256')
    expect(params.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    // The state is minted from the RFC 3986 unreserved set, which includes `.`
    // and `~`; a narrower class here fails about two runs in three for a reason
    // that has nothing to do with the state being wrong.
    expect(params.get('state')).toMatch(/^dropbox\.[A-Za-z0-9._~-]{32,}$/)
    expect(params.get('redirect_uri')).toBe(`${location.origin}/`)
    expect((params.get('scope') ?? '').split(' ')).toContain(
      'files.metadata.read'
    )
    // Nothing secret is in the URL that opens the window.
    expect(params.has('code_verifier')).toBe(false)
    // The exchange discards a refresh token, so offline access is not asked for.
    // A build that starts asking would be keeping one.
    expect(params.has('token_access_type')).toBe(false)
  } finally {
    await screen.unmount()
  }
})

it('ignores a reply this tab did not ask for, and offers its way out', async () => {
  const { screen, connect } = await pressConnect()
  const state = new URL(opened.url!).searchParams.get('state')!

  // Same origin, same shape, wrong state: a code minted for another session.
  replyFromPopup({
    state: 'dropbox.forged-state-from-another-session',
    code: 'private-code'
  })
  // The right state from a window the app did not open — another tab, or the
  // page itself — is not the answer either.
  replyFromElsewhere({ state, code: 'private-code' })
  // Nothing settles an unanswered popup except the person: the waiting note and
  // its cancel press are the app's answer to a window that never speaks.
  await expect
    .element(page.getByRole('button', { name: 'Cancel sign-in' }))
    .toBeVisible()
  await page.getByRole('button', { name: 'Cancel sign-in' }).click()
  try {
    expect(exchanges).toEqual([])
    // Cancelled, the row reads disconnected again: the connect press is back
    // under its own name, and the waiting note is gone.
    await expect.element(connect).toBeVisible()
    await expect
      .element(page.getByText(/Waiting for Dropbox to finish signing in/))
      .not.toBeInTheDocument()
    await expect
      .element(page.getByRole('button', { name: 'Cancel sign-in' }))
      .not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain('private-code')
  } finally {
    await screen.unmount()
  }
})

it('exchanges the code that came back and connects the drive', async () => {
  const { screen } = await pressConnect()
  const state = new URL(opened.url!).searchParams.get('state')!

  // The channel is the path a real popup uses when COOP takes the opener, so the
  // happy path is exercised over it, not over a synthetic event.
  replyOverChannel({ state, code: 'owned-code' })
  await expect.poll(() => exchanges.length).toBe(1)

  try {
    // One exchange, of the code that came back, with the verifier the challenge
    // was made from and the same redirect the consent asked for.
    const body = exchanges[0]!
    expect(body.get('grant_type')).toBe('authorization_code')
    expect(body.get('code')).toBe('owned-code')
    expect(body.get('code_verifier')?.length).toBe(128)
    expect(body.get('redirect_uri')).toBe(`${location.origin}/`)
    expect(body.get('client_id')).toBe('synthetic-dropbox-client')
    await expect
      .element(page.getByRole('button', { name: 'Disconnect from Dropbox' }))
      .toBeVisible()
  } finally {
    await screen.unmount()
  }
})
