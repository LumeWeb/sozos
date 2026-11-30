import { http, HttpResponse } from 'msw'
import { setupWorker } from 'msw/browser'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { openConnectedSource } from './connect-sia'

const origin = window.location.origin
const root = '/remote.php/dav/files/alice/'

function item(href: string, id: string, folder: boolean) {
  return `<d:response><d:href>${href}</d:href><d:propstat><d:prop><oc:fileid>${id}</oc:fileid><oc:id>${id}instance123</oc:id><d:resourcetype>${folder ? '<d:collection/>' : ''}</d:resourcetype><d:getetag>&quot;revision-1&quot;</d:getetag>${folder ? '' : '<d:getcontentlength>4</d:getcontentlength><d:getcontenttype>text/plain</d:getcontenttype><d:getlastmodified>Wed, 20 Jul 2022 05:12:23 GMT</d:getlastmodified>'}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
}

function listing(children: boolean) {
  return `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">${item(root, '100', true)}${children ? item(`${root}fixture.txt`, '101', false) : ''}</d:multistatus>`
}

const cors = {
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Methods': 'OPTIONS, PROPFIND, GET',
  'Access-Control-Allow-Headers':
    'Authorization, Depth, Content-Type, If-Match',
  'Content-Type': 'application/xml'
}

let rootChecks = 0
let foldersListed = 0

const nextcloud = setupWorker(
  http.all('https://cloud.example.test/*', ({ request }) => {
    if (request.method === 'OPTIONS')
      return new HttpResponse(null, { status: 204, headers: cors })
    if (request.method !== 'PROPFIND' || !request.url.endsWith(root))
      throw new Error('Unexpected Nextcloud request')
    if (
      request.headers.get('authorization') !== 'Basic YWxpY2U6YXBwLXNlY3JldA=='
    )
      throw new Error('Nextcloud app credentials missing')
    const children = request.headers.get('depth') === '1'
    if (children) foldersListed++
    else rootChecks++
    return new HttpResponse(listing(children), { status: 207, headers: cors })
  })
)

beforeAll(() => nextcloud.start({ onUnhandledRequest: 'bypass', quiet: true }))
afterAll(() => nextcloud.stop())

it('connects an in-app form and selects only validated WebDAV files', async () => {
  await openConnectedSource()
  await expect
    .element(
      page.getByText(
        /Sozos runs in your browser\. No Sozos server handles your passwords, encryption keys, or file contents/i
      )
    )
    .toBeVisible()
  await page.getByRole('button', { name: 'Connect Nextcloud' }).click()
  const dialog = page.getByRole('dialog', { name: 'Connect to Nextcloud' })
  await expect.element(dialog).toBeVisible()
  await dialog
    .getByRole('textbox', { name: 'Server URL' })
    .fill('https://cloud.example.test')
  await dialog.getByRole('textbox', { name: 'Nextcloud user ID' }).fill('alice')
  await dialog.getByLabelText('App password').fill('app-secret')
  await dialog.getByRole('button', { name: 'Connect to server' }).click()
  await expect
    .element(page.getByRole('heading', { name: 'Connected to Nextcloud.' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Disconnect from Nextcloud' }))
    .toBeVisible()
  await page.getByRole('button', { name: /Choose files/i }).click()
  await expect
    .element(page.getByRole('status', { name: 'Selected file count' }))
    .toHaveTextContent('1 file selected')
  await expect
    .element(page.getByRole('checkbox', { name: 'Select fixture.txt' }))
    .toHaveAttribute('aria-checked', 'true')
  expect(rootChecks).toBe(1)
  expect(foldersListed).toBe(1)
})
