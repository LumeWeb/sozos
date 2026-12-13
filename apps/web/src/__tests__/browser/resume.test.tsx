/**
 * A saved import, resumed in a fresh document.
 *
 * The checkpoint is written by the writer the app uses and read back by the
 * app's own reader: seeding through the screens would make the screen both the
 * subject and the setup, and a broken read would look like a broken seed.
 *
 * Nothing is reloaded. The app reads storage when it mounts, so rendering after
 * the seed is the event a reload produces.
 */
import { createMockHandlers } from '@lumeweb/sia-testing/msw'
import {
  bytesFixture,
  createMockSia,
  type MockRun
} from '@lumeweb/sia-testing/mock'
import {
  createTransferStorage,
  readStoredCheckpoint,
  writeStoredCheckpoint
} from '@sozos/persist'
import {
  ExecutionStatus,
  ItemState,
  PlanMechanism,
  Placement,
  SelectionKind,
  type ByteSize,
  type ByteTransferPlan
} from '@sozos/contracts'
import { SiaStorageWriter } from '@sozos/sia-storage'
import { encodeFileMetadata } from '@sozos/sia-storage/testing'
import { http, HttpResponse } from 'msw'
import { setupWorker } from 'msw/browser'
import { MemoryRouter } from 'react-router-dom'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import App from '@/App'
import { ThemeProvider } from '@/context/ThemeProvider'

// The run is created for the app the build ships, because the app's own worker
// asks the indexer for that app: `auth-request` compares the two ids.
const meta = new SiaStorageWriter().getAppMeta()
const app = {
  ...meta,
  id: Array.from(meta.id, (byte) => byte.toString(16).padStart(2, '0')).join('')
}
const fileBytes = Uint8Array.of(83, 105, 97, 0, 255)

const mock = createMockSia()
type Connection = ReturnType<
  ReturnType<typeof createMockHandlers>['connection']
>
let registration!: Connection
let owner!: Connection
let endpoint!: ReturnType<typeof createMockHandlers>
let run!: MockRun
let stopRun!: () => Promise<void>

/**
 * One mock run per case: a run holds the account, its objects and its approvals,
 * and a second case that inherited them would be reading the first one's work.
 */
async function startRun() {
  let release!: () => void
  let markStarted!: () => void
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  const finished = mock.run({ app }, async (open) => {
    endpoint = createMockHandlers(mock, { baseUrl: 'https://sia.mock/' })
    const actor = mock.actor('resumed browser')
    registration = endpoint.connection({
      access: open.auth.registrationAccess,
      as: actor
    })
    owner = endpoint.connection({ access: open.ownerAccess, as: actor })
    run = open
    markStarted()
    await new Promise<void>((done) => {
      release = done
    })
  })
  await started
  stopRun = async () => {
    release()
    await finished
    await endpoint.close()
  }
}

const googleRequests: string[] = []
// One service worker serves the page, so the mock's handlers and the drive's
// answer are registered together: the app's own worker fetches the one, and the
// page fetches the other.
const googleHandlers = [
  http.get('https://www.googleapis.com/*', ({ request }) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/about'))
      return HttpResponse.json({ user: { permissionId: 'synthetic-reader' } })
    if (url.pathname.endsWith('/files/root'))
      return HttpResponse.json({
        id: 'root',
        mimeType: 'application/vnd.google-apps.folder'
      })
    if (url.pathname.endsWith('/files') && url.searchParams.has('q'))
      return HttpResponse.json({ files: [] })
    if (url.pathname.endsWith('/files/photos-folder'))
      return HttpResponse.json({
        id: 'photos-folder',
        name: 'Photos',
        mimeType: 'application/vnd.google-apps.folder',
        parents: ['root']
      })
    googleRequests.push(
      `${url.pathname}${url.searchParams.get('alt') === 'media' ? ':bytes' : ':metadata'}`
    )
    expect(request.headers.get('authorization')).toBe(
      'Bearer synthetic-browser'
    )
    if (url.searchParams.get('alt') === 'media')
      return new HttpResponse(fileBytes, {
        headers: { 'Content-Type': 'application/octet-stream' }
      })
    return HttpResponse.json({
      id: 'pending',
      name: 'pending.bin',
      size: '5',
      modifiedTime: '1970-01-01T00:00:01.000Z',
      mimeType: 'application/octet-stream',
      md5Checksum: 'saved-md5',
      parents: ['photos-folder']
    })
  })
]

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
      if (substitute) {
        this.addEventListener('message', (event) => {
          const data = event.data as { kind?: string; url?: string }
          if (data.kind === 'sozos-approval' && data.url) minted.url = data.url
        })
        this.postMessage({ kind: 'sozos-resume-binding', binding })
      }
    }
  } as typeof Worker
}

/** The address the worker minted, which the mock keys its approval records by. */
const minted: { url: string | null } = { url: null }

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
  } as never
}

let pageWorker: ReturnType<typeof setupWorker>

beforeAll(async () => {
  pageWorker = setupWorker(...googleHandlers)
  await pageWorker.start({ onUnhandledRequest: 'bypass', quiet: true })
})

afterAll(() => pageWorker.stop())

beforeEach(async () => {
  await startRun()
  // The endpoint is per case, so the mock's handlers are registered per case.
  pageWorker.use(...endpoint.handlers)
})

afterEach(async () => {
  await stopRun()
})

for (const withOutput of [false, true])
  it(`resumes a saved review ${withOutput ? 'with a reviewed output' : 'without one'} and transfers only safe pending work`, async () => {
    // One page serves both cases, so what the previous one asked for is cleared
    // rather than inherited.
    googleRequests.length = 0
    minted.url = null
    const hash = `sha256:${Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', fileBytes)),
      (byte) => byte.toString(16).padStart(2, '0')
    ).join('')}` as const
    const file = await bytesFixture({
      name: 'previously uploaded',
      bytes: fileBytes
    })
    const metadataFor = (id: string) =>
      new Uint8Array(
        encodeFileMetadata({
          kind: SelectionKind.File,
          id,
          name: `${id}.bin`,
          directory: '/Photos',
          type: 'application/octet-stream',
          size: 5 as ByteSize,
          hash,
          createdAt: 1000,
          updatedAt: 1000
        })
      )
    const completed = await run.objects.upload({
      file,
      metadata: metadataFor('done')
    })
    const uncertain = await run.objects.upload({
      file,
      metadata: metadataFor('uncertain')
    })

    substituteWorker({
      registration,
      credential: registration.credential,
      owner,
      fixturePhrase: run.auth.fixturePhrase
    })
    answerGoogleSignIn()

    const seedFile = (id: string) => ({
      id,
      name: `${id}.bin`,
      path: `/Photos/${id}.bin`,
      size: 5 as ByteSize,
      modifiedTime: 1000,
      mimeType: 'application/octet-stream',
      parentId: 'photos-folder'
    })
    const selection = (id: string) => {
      const source = seedFile(id)
      return {
        kind: SelectionKind.File as const,
        file: source,
        ...(withOutput
          ? {
              output: {
                name: source.name,
                type: source.mimeType,
                size: source.size,
                directory: '/Photos',
                createdAt: 1000,
                updatedAt: 1000,
                typeBasis: 'reported' as const,
                timeBasis: 'source' as const
              }
            }
          : {})
      }
    }
    const seed = await createTransferStorage('browser')
    try {
      await writeStoredCheckpoint(seed, {
        plan: {
          id: 'browser-resume',
          totalSize: 20,
          itemCount: 4,
          createdAt: 1,
          updatedAt: 1,
          mechanism: PlanMechanism.Bytes,
          placement: Placement.PreservePath,
          source: {
            adapter: 'google-drive',
            deployment: 'https://www.googleapis.com/drive/v3',
            principal: 'synthetic-reader',
            namespace: 'root',
            root: 'root'
          },
          destination: {
            adapter: 'sia-storage',
            deployment: 'https://example.invalid',
            principal: 'synthetic-account',
            namespace: 'synthetic-app',
            root: 'objects',
            applicationId: 'synthetic-app',
            credentialPublicId: 'synthetic-credential'
          },
          items: [
            {
              id: 'done',
              selection: selection('done'),
              state: ItemState.Completed,
              retryCount: 0,
              objectId: completed.id,
              outcome: { kind: 'committed' as const },
              attemptId: 'completed-attempt',
              retryable: false
            },
            {
              id: 'pending',
              selection: selection('pending'),
              state: ItemState.Pending,
              retryCount: 0
            },
            {
              id: 'interrupted',
              selection: selection('interrupted'),
              state: ItemState.InProgress,
              retryCount: 0,
              attemptId: 'interrupted-attempt'
            },
            {
              id: 'uncertain',
              selection: selection('uncertain'),
              state: ItemState.Failed,
              retryable: false,
              retryCount: 0,
              error: 'Pin acknowledgement lost',
              acknowledgedObjectIds: [uncertain.id],
              outcome: { kind: 'unknown' as const },
              attemptId: 'uncertain-attempt'
            }
          ]
        } as ByteTransferPlan,
        status: ExecutionStatus.Paused,
        savedAt: 1,
        writePlan: true,
        dirty: [0, 1, 2, 3]
      })
    } finally {
      await seed.dispose()
    }

    await render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/']}>
          <App />
        </MemoryRouter>
      </ThemeProvider>
    )
    await page.getByRole('button', { name: /^Continue saved import/ }).click()
    // A resume reconnects: the screen does not offer a new account.
    expect(document.body.textContent).not.toContain('Create new access')
    expect(googleRequests).toEqual([])
    // A resume names the provider its plan recorded, so the provider rows have
    // no choice to offer; the app row is what starts the reconnection.
    await page
      .getByRole('group', { name: 'Registered destination apps' })
      .getByRole('button')
      .first()
      .click()
    await page.getByRole('button', { name: 'Use an existing account' }).click()
    await page.getByRole('button', { name: 'Request approval' }).click()

    await page.getByRole('button', { name: 'Open approval in new tab' }).click()
    // The worker presents the address over HTTPS; the mock minted it under the
    // endpoint's own root, which is what its approval records are keyed by.
    await expect.poll(() => minted.url).not.toBeNull()
    await run.auth.approve(minted.url!)
    // A reconnection proves the account with its own words, not a new phrase.
    await page
      .getByRole('textbox', { name: 'Recovery words' })
      .fill(run.auth.fixturePhrase)
    await page.getByRole('button', { name: 'Connect app' }).click()
    await expect.element(page.getByText('Sia Storage is ready.')).toBeVisible()
    expect(googleRequests).toEqual([])

    const drive = page.getByRole('button', { name: 'Connect Google Drive' })
    await drive.click()
    const explained = page.getByRole('button', { name: 'Continue to Google' })
    if (await explained.query()) await explained.click()
    await page.getByRole('button', { name: /Review what remains/i }).click()
    await expect
      .element(page.getByRole('heading', { name: 'Review your saved import.' }))
      .toBeVisible()
    await expect.element(page.getByRole('checkbox')).not.toBeInTheDocument()
    await page
      .getByRole('button', { name: /^Continue saved import/, exact: true })
      .click()
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await expect
      .element(page.getByText('Some files need checking'))
      .toBeVisible()
    // Only the pending file is read, and it is read as metadata then bytes.
    await expect.poll(() => googleRequests.length).toBe(2)
    expect(googleRequests).toEqual([
      '/drive/v3/files/pending:metadata',
      '/drive/v3/files/pending:bytes'
    ])

    const read = await createTransferStorage('browser')
    try {
      const checkpoint = await readStoredCheckpoint(read, 'browser-resume')
      expect(checkpoint?.plan.items[0]?.objectId).toBe(completed.id)
      expect(checkpoint?.plan.items[2]).toMatchObject({
        state: ItemState.Failed,
        retryable: false
      })
      expect(checkpoint?.plan.items[3]?.acknowledgedObjectIds).toEqual([
        uncertain.id
      ])
    } finally {
      await read.dispose()
    }
  })
