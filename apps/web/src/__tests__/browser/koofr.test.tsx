import { http, HttpResponse } from 'msw'
import { setupWorker } from 'msw/browser'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { openConnectedSource } from './connect-sia'

const appCredential = 'Basic YWxpY2VAZXhhbXBsZS50ZXN0OmFwcC1wYXNz'
const origin = window.location.origin
const cors = {
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Methods': 'OPTIONS, GET',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type'
}
const requests: string[] = []

// A write is the regression this file is about, and a write MSW does not answer
// leaves the sandbox carrying the credential, so every method is answered here.
const writes: string[] = []

const koofr = setupWorker(
  http.options('https://app.koofr.net/*', () =>
    // A 204 has no body, and Response rejects one.
    HttpResponse.json(null, { status: 204, headers: cors })
  ),
  http.get('https://app.koofr.net/*', ({ request }) => {
    expect(request.headers.get('authorization')).toBe(appCredential)
    const url = new URL(request.url)
    requests.push(url.pathname)
    const body = (() => {
      if (url.pathname === '/api/v2.1/user')
        return { id: 'user-123', email: 'alice@example.test' }
      if (url.pathname === '/api/v2.1/mounts')
        return {
          mounts: [{ id: 'primary-123', isPrimary: true, online: true }]
        }
      if (url.pathname === '/api/v2.1/mounts/primary-123/files/list') {
        expect(url.searchParams.get('path')).toBe('/')
        return {
          files: [
            {
              name: 'fixture.txt',
              type: 'file',
              size: 4,
              modified: 1658293943000,
              contentType: 'text/plain'
            }
          ]
        }
      }
      throw new Error(`Unexpected Koofr request: ${url.pathname}`)
    })()
    return HttpResponse.json(body, {
      headers: { ...cors, 'Content-Type': 'application/json' }
    })
  }),
  http.all('https://app.koofr.net/*', ({ request }) => {
    writes.push(`${request.method} ${new URL(request.url).pathname}`)
    return HttpResponse.json(
      { message: 'write' },
      { status: 500, headers: cors }
    )
  })
)

beforeAll(() => koofr.start({ onUnhandledRequest: 'bypass', quiet: true }))
afterAll(() => koofr.stop())

it('uses app credentials only for browser reads from primary storage', async () => {
  await openConnectedSource()
  await page.getByRole('button', { name: 'Connect Koofr' }).click()
  const dialog = page.getByRole('dialog', { name: 'Connect to Koofr' })
  await expect.element(dialog).toBeVisible()
  await dialog
    .getByRole('textbox', { name: 'Koofr email' })
    .fill('alice@example.test')
  await dialog.getByLabelText('App password').fill('app-pass')
  await dialog.getByRole('button', { name: 'Connect to Koofr' }).click()
  await expect
    .element(page.getByRole('heading', { name: 'Connected to Koofr.' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Disconnect from Koofr' }))
    .toBeVisible()
  await page.getByRole('button', { name: /Choose files/i }).click()
  await expect
    .element(page.getByRole('status', { name: 'Selected file count' }))
    .toHaveTextContent('1 file selected')
  await expect
    .element(page.getByRole('checkbox', { name: 'Select fixture.txt' }))
    .toBeChecked()
  // The order the flow makes its reads in, with each read once: describing a
  // source repeats the two identity reads, and a correct implementation may.
  expect([...new Set(requests)]).toEqual([
    '/api/v2.1/user',
    '/api/v2.1/mounts',
    '/api/v2.1/mounts/primary-123/files/list'
  ])
  // Reading is the whole flow; nothing carried this credential out to a write.
  expect(writes).toEqual([])
})
