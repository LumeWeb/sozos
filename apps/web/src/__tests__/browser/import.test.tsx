/**
 * A fresh import, from the front door to the bytes in the registered app.
 *
 * The store this reads from and the store it writes to are fixtures; the wizard,
 * the review, the transfer coordinator and the worker are the app's. The readback
 * at the end goes through the mock's own reader rather than the screen, so what
 * is asserted is the object the app stored, not what the app says about it.
 */
import { createMockHandlers } from '@lumeweb/sia-testing/msw'
import { createMockSia, type MockRun } from '@lumeweb/sia-testing/mock'
import { SiaStorageWriter } from '@sozos/sia-storage'
import { decodeFileMetadata } from '@sozos/sia-storage/testing'
import { http, HttpResponse } from 'msw'
import { setupWorker } from 'msw/browser'
import { MemoryRouter } from 'react-router-dom'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import App from '@/App'
import { ThemeProvider } from '@/context/ThemeProvider'

// The run is created for the app the build ships, because the app's own worker
// asks the indexer for that app: the approval request compares the two ids.
const meta = new SiaStorageWriter().getAppMeta()
const app = {
  ...meta,
  id: Array.from(meta.id, (byte) => byte.toString(16).padStart(2, '0')).join('')
}
const content = Uint8Array.of(83, 105, 97, 0, 255)
const file = {
  id: 'file-1',
  name: 'photo.bin',
  size: String(content.length),
  mimeType: 'application/octet-stream',
  modifiedTime: '1970-01-01T00:00:01.000Z',
  parents: ['actual-root-id']
}
const empty = { ...file, id: 'empty-1', name: 'empty.bin', size: '0' }

const mock = createMockSia()
type Connection = ReturnType<
  ReturnType<typeof createMockHandlers>['connection']
>
type Started = {
  registration: Connection
  owner: Connection
  phrase: string
  endpoint: ReturnType<typeof createMockHandlers>
  approve: MockRun['auth']['approve']
  ownerAccess: Parameters<typeof mock.reader>[0]['access']
  stop: () => Promise<void>
}

/** One run per case: a run holds its account and its approvals, and a second
 * case that inherited them would be reading the first one's work. */
async function startRun(): Promise<Started> {
  let release!: () => void
  let markStarted!: () => void
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  let started_run!: Started
  const finished = mock.run({ app }, async (open) => {
    const endpoint = createMockHandlers(mock, { baseUrl: 'https://sia.mock/' })
    const actor = mock.actor('fresh browser import')
    started_run = {
      registration: endpoint.connection({
        access: open.auth.registrationAccess,
        as: actor
      }),
      owner: endpoint.connection({ access: open.ownerAccess, as: actor }),
      phrase: open.auth.fixturePhrase,
      endpoint,
      approve: open.auth.approve,
      ownerAccess: open.ownerAccess,
      stop: async () => {
        release()
        await finished
        await endpoint.close()
      }
    }
    markStarted()
    await new Promise<void>((done) => {
      release = done
    })
  })
  await started
  return started_run
}

// What the run asked the drive for, in the order it asked: the read before the
// import is the review's own, and the second is the copy.
const downloaded: string[] = []

const googleHandlers = [
  http.get('https://www.googleapis.com/*', ({ request }) => {
    const url = new URL(request.url)
    expect(request.headers.get('authorization')).toBe(
      'Bearer synthetic-browser'
    )
    if (url.pathname.endsWith('/about'))
      return HttpResponse.json({ user: { permissionId: 'synthetic-reader' } })
    if (url.pathname.endsWith('/files/root'))
      return HttpResponse.json({
        id: 'actual-root-id',
        mimeType: 'application/vnd.google-apps.folder'
      })
    if (url.pathname.endsWith('/files') && url.searchParams.has('q'))
      return HttpResponse.json({ files: [file, empty] })
    if (
      url.pathname.endsWith('/files/file-1') &&
      url.searchParams.get('alt') === 'media'
    ) {
      downloaded.push(url.pathname)
      return new HttpResponse(content, {
        headers: { 'Content-Type': 'application/octet-stream' }
      })
    }
    if (url.pathname.endsWith('/files/file-1')) return HttpResponse.json(file)
    if (url.searchParams.get('alt') === 'media')
      return new HttpResponse(content, {
        headers: { 'Content-Type': 'application/octet-stream' }
      })
    return HttpResponse.json({ ...file, id: url.pathname.split('/').pop() })
  })
]

/** The address the worker minted, which the mock keys its approvals by. */
const minted: { url: string | null } = { url: null }

let restoreWorker: (() => void) | undefined

/** The app builds its transport's worker on the first connection, so this is early enough. */
function substituteWorker(binding: unknown) {
  const Native = window.Worker
  window.Worker = class extends Native {
    constructor(url: string | URL, options?: WorkerOptions) {
      const substitute = String(url).includes('/sia-worker.')
      super(
        substitute ? new URL('./resume.worker.ts', import.meta.url) : url,
        options
      )
      if (!substitute) return
      this.addEventListener('message', (event) => {
        const data = event.data as { kind?: string; url?: string }
        if (data.kind === 'sozos-approval' && data.url) minted.url = data.url
      })
      this.postMessage({
        kind: 'sozos-resume-binding',
        binding: { ...(binding as object), mode: 'create' }
      })
    }
  } as typeof Worker
  restoreWorker = () => {
    window.Worker = Native
  }
}

/** Google's own script is the one thing here that cannot be fetched, so the
 * identity client is answered in the tab: the shape the drive reads is
 * `initTokenClient(config).requestAccessToken()` calling `config.callback`. */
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

let pageWorker: ReturnType<typeof setupWorker>

beforeAll(async () => {
  pageWorker = setupWorker(...googleHandlers)
  await pageWorker.start({ onUnhandledRequest: 'bypass', quiet: true })
})

afterAll(() => pageWorker.stop())

afterEach(() => {
  restoreWorker?.()
  restoreWorker = undefined
  minted.url = null
  downloaded.length = 0
  // The endpoint is per case, so its handlers are removed with it.
  pageWorker.resetHandlers()
})

// The wizard is one flow at both sizes, so both are driven: a step that only
// fits on a desktop is the failure this would otherwise miss.
for (const viewport of [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'narrow', width: 390, height: 844 }
])
  it(`imports a cloud file into the registered app at ${viewport.name} size`, async () => {
    await page.viewport(viewport.width, viewport.height)
    const run = await startRun()
    pageWorker.use(...run.endpoint.handlers)
    substituteWorker({
      registration: run.registration,
      owner: run.owner,
      fixturePhrase: run.phrase
    })
    answerGoogleSignIn()

    const screen = await render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/']}>
          <App />
        </MemoryRouter>
      </ThemeProvider>
    )
    try {
      await page.getByRole('button', { name: /Set up your import/i }).click()
      await expect
        .element(page.getByRole('heading', { name: 'Set up your import.' }))
        .toBeVisible()
      await page
        .getByRole('button', { name: /Sia Storage Free account available/i })
        .click()
      await page.getByRole('button', { name: 'Create new access' }).click()
      const saved = page.getByRole('checkbox', {
        name: /I saved these recovery words/i
      })
      await expect.element(saved).toBeVisible()
      await saved.click()
      await page.getByRole('button', { name: 'Request approval' }).click()
      await expect
        .element(page.getByRole('heading', { name: 'Approve Sia Storage' }))
        .toBeVisible()
      await page
        .getByRole('button', { name: 'Open approval in new tab' })
        .click()
      await expect.poll(() => minted.url).not.toBeNull()
      await run.approve(minted.url!)
      await page.getByRole('button', { name: 'Connect app' }).click()
      await expect
        .element(page.getByText('Sia Storage is ready.'))
        .toBeVisible()
      // Both cards are on one screen, so the drive is already in reach.
      await expect
        .element(
          page.getByRole('heading', { name: 'Choose your cloud drive.' })
        )
        .toBeVisible()
      expect(downloaded).toEqual([])

      await page.getByRole('button', { name: 'Connect Google Drive' }).click()
      // The drive explains the ask before Google does, and the press that
      // accepts it is what starts the sign-in.
      const explained = page.getByRole('button', { name: 'Continue to Google' })
      if (await explained.query()) await explained.click()
      await page.getByRole('button', { name: /Choose files/i }).click()
      const pick = page.getByRole('checkbox', { name: 'Select photo.bin' })
      await expect.element(pick).toBeChecked()
      await page.getByRole('button', { name: /Review selected files/i }).click()
      await expect
        .element(page.getByRole('heading', { name: 'Check before importing.' }))
        .toBeVisible()
      await expect
        .element(page.getByRole('button', { name: /^Start import/ }))
        .toBeEnabled()
      expect(downloaded).toEqual(['/drive/v3/files/file-1'])

      await page.getByRole('button', { name: /^Start import/ }).click()
      // The press is confirmed once more before anything is copied.
      await page.getByRole('button', { name: 'Continue', exact: true }).click()
      await expect.element(page.getByText('Import complete')).toBeVisible()
      await expect
        .element(page.getByText('Sia confirmed this copy.', { exact: true }))
        .toBeVisible()
      // Two measures on two levels: the run counts files, and the group that
      // holds them counts blocks. A blocks strip outside a group would be a
      // measure of nothing, so the one the screen draws sits inside that box.
      const blocks = [
        ...document.querySelectorAll(
          '[role="progressbar"][aria-label^="Blocks"]'
        )
      ]
      expect(blocks).toHaveLength(1)
      expect(blocks[0]!.closest('[data-slot="run-group"]')).not.toBeNull()
      expect(document.querySelectorAll('[data-slot="run-group"]')).toHaveLength(
        1
      )

      const reader = mock.reader({
        access: run.ownerAccess,
        as: mock.actor('fresh browser readback')
      })
      const objects = await reader.objects({ offset: 0, limit: 10 })
      expect(objects.objects).toHaveLength(1)
      const object = objects.objects[0]!
      expect(
        decodeFileMetadata(Uint8Array.from(object.metadata).buffer)
      ).toMatchObject({
        name: 'photo.bin',
        directory: '',
        size: content.length
      })
      expect([
        ...(await new Response(await reader.download(object)).bytes())
      ]).toEqual([...content])
      await reader.close()
    } finally {
      await screen.unmount()
      await run.stop()
    }
  })
