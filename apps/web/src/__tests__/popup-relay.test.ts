import { beforeEach, expect, it, vi } from 'vitest'
import { RELAY_FAILED } from '../popup-relay'

const relay = vi.hoisted(() => ({ openSignInRelay: vi.fn() }))
vi.mock('@sozos/onedrive', () => ({
  SIGN_IN_RELAY_PAGE: 'popup-relay.html',
  openSignInRelay: relay.openSignInRelay
}))

beforeEach(() => {
  relay.openSignInRelay.mockReset()
})

it('asks the drive to run its relay, and reports nothing when it works', async () => {
  const { startRelay } = await import('../popup-relay')
  const report = vi.fn()
  startRelay(report)
  expect(relay.openSignInRelay).toHaveBeenCalledOnce()
  expect(report).not.toHaveBeenCalled()
})

it('reports a sign-in window that could not open, in words a person can act on', async () => {
  relay.openSignInRelay.mockImplementation(() => {
    throw new Error('popup_relay_no_opener')
  })
  const { startRelay } = await import('../popup-relay')
  const report = vi.fn()
  startRelay(report)
  expect(report).toHaveBeenCalledWith(RELAY_FAILED)
  expect(RELAY_FAILED).toContain('Close this and try again')
  // Nothing about the drive is named: this page belongs to the site.
  expect(RELAY_FAILED).not.toMatch(/microsoft|onedrive|msal/i)
})

it("names the library's own reason, so a failure here can be reported", async () => {
  relay.openSignInRelay.mockImplementation(() => {
    throw Object.assign(new Error('nope'), {
      errorCode: 'popup_relay_unsupported_flow',
      subError: 'popup_relay_no_opener'
    })
  })
  const { startRelay } = await import('../popup-relay')
  const report = vi.fn()
  startRelay(report)
  expect(report).toHaveBeenCalledWith(
    `${RELAY_FAILED} (popup_relay_unsupported_flow / popup_relay_no_opener)`
  )
})
