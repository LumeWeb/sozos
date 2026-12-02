import { expect, it, vi } from 'vitest'
import { MS_AUTHORITY, MS_AUTHORITY_ORIGIN } from '../authority'
import { openSignInRelay } from '../relay'

const relay = vi.hoisted(() => ({ runPopupRelay: vi.fn() }))
vi.mock('@azure/msal-browser/popup-relay', () => ({
  runPopupRelay: relay.runPopupRelay
}))

it('runs the authenticated relay protocol, and reaches one origin', () => {
  openSignInRelay()
  expect(relay.runPopupRelay).toHaveBeenCalledWith({
    protocolVersion: 2,
    allowedAuthorityOrigins: ['https://login.microsoftonline.com'],
    timeoutMs: 600_000,
    popupWindowAttributes: { popupSize: { width: 600, height: 700 } }
  })
})

it('reads that origin off the authority, so the two cannot drift', () => {
  // The allow-list is the configured authority's origin, not a second copy of
  // the address that a changed authority would leave behind.
  expect(new URL(MS_AUTHORITY).origin).toBe(MS_AUTHORITY_ORIGIN)
  expect(MS_AUTHORITY_ORIGIN).toBe('https://login.microsoftonline.com')
})
