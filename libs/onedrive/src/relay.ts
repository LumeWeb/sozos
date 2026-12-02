import { runPopupRelay } from '@azure/msal-browser/popup-relay'
import { MS_AUTHORITY_ORIGIN } from './authority'

/**
 * The page the site serves for this relay, at the root of the site.
 *
 * The client configures MSAL with it and the site serves it; a test in the app
 * reads both, so the two cannot name different pages.
 */
export const SIGN_IN_RELAY_PAGE = 'popup-relay.html'

/**
 * Runs the page MSAL opens in place of the provider.
 *
 * Microsoft's window is cross-origin, and a page carrying the app's COOP policy
 * cannot read whether it is still open: MSAL says so in the console and then
 * waits out its timeout for a window the person already closed. The relay page
 * is served without that policy, so it opens the window, looks at it, and hands
 * the answer back to the app.
 *
 * The page itself belongs to the site — a host decides what it serves — so this
 * module is the drive's whole contribution to it, and the allow-list is derived
 * from the authority above rather than written out a second time.
 */
export function openSignInRelay(): void {
  runPopupRelay({
    // Version 2 authenticates the handoff; version 1 executes navigation
    // descriptors carried in the URL fragment.
    protocolVersion: 2,
    allowedAuthorityOrigins: [MS_AUTHORITY_ORIGIN],
    // Long enough for a password, a second factor and a consent screen.
    timeoutMs: 10 * 60_000,
    // The size the provider asks MSAL for, so both windows look alike.
    popupWindowAttributes: { popupSize: { width: 600, height: 700 } }
  })
}
