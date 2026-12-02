import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { RELAY_PATH } from '@/../vite-headers'
import { SIGN_IN_RELAY_PAGE } from '@sozos/onedrive'

/**
 * The site serves a popup relay page; it does not know what a drive needs on it.
 *
 * A page that named an authority, an endpoint or a vendor's library would be a
 * drive's requirements written into the app, and the next drive that needs a
 * relay would mean editing this file. The page asks the drive instead, so the
 * allow-list and the protocol live where the sign-in does.
 */
const page = readFileSync(new URL('../popup-relay.ts', import.meta.url), 'utf8')

it('asks a drive for its relay rather than naming what a drive needs', () => {
  expect(page).toContain('@sozos/onedrive')
  for (const drive of [
    'login.microsoftonline.com',
    'graph.microsoft.com',
    '@azure/msal-browser',
    'oauth'
  ])
    expect(page).not.toContain(drive)
})

it('serves the page the drive points its sign-in library at', () => {
  // One page, two files that have to agree: the drive configures MSAL with this
  // name, and the build serves it here. A drift between them is a 404 opened as
  // the sign-in window.
  expect(RELAY_PATH).toBe(`/${SIGN_IN_RELAY_PAGE}`)
})
