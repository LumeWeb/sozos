/**
 * The header pair the popup providers need, read off the server that sends it.
 *
 * It lives in a Vite middleware rather than in the app, so nothing in the page
 * can observe it, and both ways of getting it wrong fail silently: without
 * `same-origin-allow-popups` a provider popup loses its opener, and with the
 * header on the redirect bridge that page cannot answer the tab that opened it.
 */
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'
import { afterAll, beforeAll, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const POPUP_COOP = 'same-origin-allow-popups'

let server: ViteDevServer
let base: string

beforeAll(async () => {
  server = await createServer({ root, server: { port: 0 } })
  await server.listen()
  base = server.resolvedUrls!.local[0]!
}, 60_000)

afterAll(() => server.close())

it('serves popup-compatible COOP to browser OAuth providers', async () => {
  const response = await fetch(base)
  expect(response.headers.get('cross-origin-opener-policy')).toBe(POPUP_COOP)
  await response.body?.cancel()
})

it('leaves the redirect bridge without COOP', async () => {
  const response = await fetch(new URL('/redirect.html', base))
  expect(response.headers.get('cross-origin-opener-policy')).toBeNull()
  await response.body?.cancel()
})
