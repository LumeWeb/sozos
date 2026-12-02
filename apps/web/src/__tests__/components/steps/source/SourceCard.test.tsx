import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SourceCard } from '@/components/steps/source/SourceCard'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'
import { act } from '@/__tests__/test-utils/act'
import {
  completeReturningSignIn,
  takeCompletedSignIn
} from '@/lib/complete-sign-in'
import { rememberReturningDrive } from '@/lib/returning-drive'

/**
 * A drive session opened whole: the provider and the account it reads as.
 *
 * The session holds a provider and an account. The assertion names both values:
 * a provider installed without the token it signed in with fails on the first
 * read.
 */
const session = (name?: string) =>
  expect.objectContaining({
    provider: name ? expect.objectContaining({ name }) : expect.anything(),
    auth: expect.objectContaining({ accessToken: expect.any(String) })
  })

const state = vi.hoisted(() => ({
  sourceProvider: null as { name: string; disconnect?: () => void } | null,
  openSource: vi.fn(),
  closeSource: vi.fn(),
  setSelectedFiles: vi.fn(),
  setTransferPlan: vi.fn(),
  hasIncompleteMigration: false,
  dismissIncompleteMigration: vi.fn(),
  beginResume: vi.fn(),
  leaveResume: vi.fn(async () => {}),
  isResuming: false,
  isExecuting: false,
  migrationPlan: null as { source: { adapter: string } } | null,
  checkpointError: null,
  migrationError: null,
  setMigrationError: vi.fn()
}))
const authenticate = vi.hoisted(() => vi.fn())
const completeSignIn = vi.hoisted(() => vi.fn())
const restoreSession = vi.hoisted(() => vi.fn())
const disconnect = vi.hoisted(() => vi.fn())
const renew = vi.hoisted(() => vi.fn())
const googleRenew = vi.hoisted(() => vi.fn())
const googleInteractive = vi.hoisted(() => vi.fn())
// Mirrors the real contract: the first call loads Google's script, later calls
// return nothing because it is already there.
const googleScript = vi.hoisted(() => ({ loaded: false }))
const popupPreparation = vi.hoisted(() => ({
  enabled: false,
  prepare: vi.fn(),
  create: vi.fn()
}))
const nextcloudCreate = vi.hoisted(() => vi.fn())
const koofrCreate = vi.hoisted(() => vi.fn())
vi.mock('@/context', () => ({ useMigration: () => state }))
vi.mock('@/plugins', async () => {
  const { CloudRegistry } = await import('@sozos/cloud')
  const { gdrivePlugin } = await import('@sozos/google-drive')
  const { dropboxPlugin } = await import('@sozos/dropbox')
  const { onedrivePlugin } = await import('@sozos/onedrive')
  const { nextcloudPlugin } = await import('@sozos/nextcloud')
  const { koofrPlugin } = await import('@sozos/koofr')
  // The drives are the real ones: their names, their forms, their notes and the
  // build variables they read are the drivers' business, and a fake that
  // restated any of it would stop this suite from noticing when they disagree.
  // Only the network side is replaced.
  const bodies: Record<string, (config?: Record<string, unknown>) => unknown> =
    {
      'google-drive': () => ({
        name: 'google-drive',
        authenticate,
        restoreSession,
        renewsFromCache: true,
        refreshAuth: googleRenew,
        allowInteractiveAuth: googleInteractive,
        preparePopupAuth: () => {
          if (googleScript.loaded) return
          return Promise.resolve().then(() => {
            googleScript.loaded = true
          })
        }
      }),
      dropbox: () => {
        popupPreparation.create()
        return {
          name: 'dropbox',
          authenticate,
          restoreSession,
          disconnect,
          ...(popupPreparation.enabled
            ? { preparePopupAuth: popupPreparation.prepare }
            : {})
        }
      },
      onedrive: () => ({
        name: 'onedrive',
        authenticate,
        completeSignIn,
        restoreSession,
        renewsFromCache: true,
        refreshAuth: renew
      }),
      nextcloud: (config) => nextcloudCreate(config),
      koofr: (config) => koofrCreate(config)
    }
  const registry = new CloudRegistry()
  for (const plugin of [
    gdrivePlugin,
    dropboxPlugin,
    onedrivePlugin,
    nextcloudPlugin,
    koofrPlugin
  ])
    registry.registerPlugin(plugin.name, {
      ...plugin,
      create: bodies[plugin.name] as never
    })
  return { cloudRegistry: registry }
})
beforeEach(() => {
  vi.clearAllMocks()
  // This suite is about drives that start, so the build it runs against carries
  // their client ids. The build that carries none is the next test down.
  vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'synthetic-google')
  vi.stubEnv('VITE_DROPBOX_CLIENT_ID', 'synthetic-dropbox')
  vi.stubEnv('VITE_ONEDRIVE_CLIENT_ID', 'synthetic-onedrive')
  // A drive sign-in now survives a reload, so one test must not hand a session
  // to the next one.
  sessionStorage.clear()
  // A returning page's URL is the test's to set, and one test must not leave
  // Microsoft's answer in the address bar for the next one.
  history.replaceState(null, '', '/#/connect')
  completeSignIn.mockReset()
  popupPreparation.enabled = false
  googleScript.loaded = false
  nextcloudCreate.mockImplementation(() => ({
    name: 'nextcloud',
    authenticate
  }))
  koofrCreate.mockImplementation(() => ({ name: 'koofr', authenticate }))
  renew.mockReset()
  googleRenew.mockReset()
  googleInteractive.mockReset()
  state.sourceProvider = null
  state.isResuming = false
  state.isExecuting = false
  state.migrationPlan = null
  state.hasIncompleteMigration = false
  authenticate.mockResolvedValue({
    accessToken: 'offline-token',
    expiresAt: Date.now() + 3600000,
    scopes: []
  })
})
afterEach(() => {
  vi.unstubAllEnvs()
})
async function mount() {
  return await render(
    <MemoryRouter>
      <SourceCard />
    </MemoryRouter>
  )
}

it('refuses a drive this build cannot configure, in the card, without opening a window', async () => {
  vi.stubEnv('VITE_GOOGLE_CLIENT_ID', '')
  await mount()
  await userEvent.click(
    page.getByRole('button', { name: 'Connect Google Drive' })
  )
  const refusal = await page.getByRole('alert')
  // The reason names the variable, which is the part a deployment acts on.
  await expect.element(refusal.getByText(/VITE_GOOGLE_CLIENT_ID/)).toBeVisible()
  // Readiness says this build holds a Dropbox id; it says nothing about whether
  // Dropbox will answer. The note does not speak for the drives it did not check.
  await expect.element(page.getByText(/still work/i)).not.toBeInTheDocument()
  await expect.element(page.getByText(/other drives/i)).not.toBeInTheDocument()
  // Nothing was opened, and nothing was asked to be read about a sign-in that
  // cannot happen.
  await expect
    .element(
      page.getByRole('dialog', { name: /Before you connect Google Drive/i })
    )
    .not.toBeInTheDocument()
  // The rest of the card is the card it was.
  await expect
    .element(page.getByRole('button', { name: 'Connect Dropbox' }))
    .toBeVisible()
  expect(authenticate).not.toHaveBeenCalled()
})

// Every drive is a plugin, so the app cannot name one in a promise meant to
// cover all of them, and adding a drive must not make the copy false.
it('says where sign-in details go without naming any of the drives', async () => {
  await mount()
  const promise = page.getByText(
    /your browser sends sign-in details straight to the drive/i
  )
  for (const drive of ['Nextcloud', 'Google', 'Dropbox', 'OneDrive', 'Koofr'])
    expect(promise.element().textContent).not.toContain(drive)
})

it('stops explaining a drive the moment another one is chosen', async () => {
  vi.stubEnv('VITE_GOOGLE_CLIENT_ID', '')
  await mount()
  await userEvent.click(
    page.getByRole('button', { name: 'Connect Google Drive' })
  )
  await expect.element(page.getByRole('alert')).toBeVisible()
  await userEvent.click(page.getByRole('button', { name: 'Connect Koofr' }))
  await expect
    .element(page.getByText(/isn’t available in this build/))
    .not.toBeInTheDocument()
  await expect
    .element(page.getByRole('dialog', { name: 'Connect to Koofr' }))
    .toBeVisible()
})

it('explains that drive access is direct and selected files leave the browser encrypted', async () => {
  await mount()
  await expect
    .element(page.getByRole('heading', { name: 'Choose your cloud drive.' }))
    .toBeVisible()
  await expect
    .element(page.getByText(/Connect the drive that holds your files/i))
    .toBeVisible()
  await expect
    .element(
      page.getByText(
        /Sozos runs in your browser\. No Sozos server handles your passwords, encryption keys, or file contents/i
      )
    )
    .toBeVisible()
  await expect
    .element(
      page.getByText(
        /your browser sends sign-in details straight to the drive/i
      )
    )
    .toBeVisible()
  await expect
    .element(
      page.getByText(
        /files you choose are encrypted on your device before they’re uploaded to Sia/i
      )
    )
    .toBeVisible()
})

it('connects Koofr with an app password without opening an OAuth popup', async () => {
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Connect Koofr' }))
  await expect
    .element(page.getByRole('dialog', { name: 'Connect to Koofr' }))
    .toBeVisible()
  await userEvent.type(
    page.getByRole('textbox', { name: 'Koofr email' }),
    'alice@example.test'
  )
  await userEvent.type(page.getByLabelText('App password'), 'app-pass')
  await userEvent.click(page.getByRole('button', { name: 'Connect to Koofr' }))
  expect(koofrCreate).toHaveBeenCalledWith({
    email: 'alice@example.test',
    appPassword: 'app-pass'
  })
  expect(state.openSource).toHaveBeenCalledWith(session('koofr'))
  expect(popupPreparation.create).not.toHaveBeenCalled()
})

it('opens an in-app Nextcloud connection form instead of starting OAuth', async () => {
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Connect Nextcloud' }))
  await expect
    .element(page.getByRole('dialog', { name: 'Connect to Nextcloud' }))
    .toBeVisible()
  expect(authenticate).not.toHaveBeenCalled()
  await userEvent.type(
    page.getByRole('textbox', { name: 'Server URL' }),
    'https://cloud.example.test/subpath'
  )
  await userEvent.type(
    page.getByRole('textbox', { name: 'Nextcloud user ID' }),
    'alice'
  )
  await userEvent.type(page.getByLabelText('App password'), 'app-secret')
  await userEvent.click(page.getByRole('button', { name: 'Connect to server' }))
  expect(nextcloudCreate).toHaveBeenCalledWith({
    serverUrl: 'https://cloud.example.test/subpath',
    username: 'alice',
    appPassword: 'app-secret'
  })
  expect(state.openSource).toHaveBeenCalledWith(session('nextcloud'))
  expect(state.setSelectedFiles).toHaveBeenCalledWith([])
})

it('warns that a Nextcloud server has to allow WebDAV from this site before connecting', async () => {
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Connect Nextcloud' }))
  const dialog = page.getByRole('dialog', { name: 'Connect to Nextcloud' })
  const note = dialog.getByText(/WebAppPassword|proxy rule/i).element()
  // The origin is the actionable part: it is the address that has to be allowed.
  expect(note.textContent).toContain(window.location.origin)
})

it('keeps Nextcloud credentials available for correction without changing the source on connection failure', async () => {
  authenticate.mockRejectedValue(
    new Error('WebDAV access from this app was refused')
  )
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Connect Nextcloud' }))
  await userEvent.type(
    page.getByRole('textbox', { name: 'Server URL' }),
    'https://cloud.example.test'
  )
  await userEvent.type(
    page.getByRole('textbox', { name: 'Nextcloud user ID' }),
    'alice'
  )
  await userEvent.type(page.getByLabelText('App password'), 'secret')
  await userEvent.click(page.getByRole('button', { name: 'Connect to server' }))
  await expect
    .element(page.getByRole('alert'))
    .toHaveTextContent('WebDAV access from this app was refused')
  await expect
    .element(page.getByRole('dialog', { name: 'Connect to Nextcloud' }))
    .toBeVisible()
  expect(state.openSource).not.toHaveBeenCalled()
})

it('reconnects a saved Nextcloud import without resetting its selection', async () => {
  state.isResuming = true
  state.migrationPlan = { source: { adapter: 'nextcloud' } }
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Connect Nextcloud' }))
  await userEvent.type(
    page.getByRole('textbox', { name: 'Server URL' }),
    'https://cloud.example.test'
  )
  await userEvent.type(
    page.getByRole('textbox', { name: 'Nextcloud user ID' }),
    'alice'
  )
  await userEvent.type(page.getByLabelText('App password'), 'secret')
  await userEvent.click(page.getByRole('button', { name: 'Connect to server' }))
  expect(state.openSource).toHaveBeenCalledOnce()
  expect(state.setSelectedFiles).not.toHaveBeenCalled()
})

it('cancels a pending Nextcloud check without adopting late credentials', async () => {
  let release!: (session: unknown) => void
  const pending = new Promise((resolve) => {
    release = resolve
  })
  authenticate.mockReturnValue(pending)
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Connect Nextcloud' }))
  await userEvent.type(
    page.getByRole('textbox', { name: 'Server URL' }),
    'https://cloud.example.test'
  )
  await userEvent.type(
    page.getByRole('textbox', { name: 'Nextcloud user ID' }),
    'alice'
  )
  await userEvent.type(page.getByLabelText('App password'), 'secret')
  await userEvent.click(page.getByRole('button', { name: 'Connect to server' }))
  await userEvent.click(page.getByRole('button', { name: 'Cancel' }))
  await act(async () =>
    release({
      accessToken: 'late',
      scopes: [],
      expiresAt: Date.now() + 3600000
    })
  )
  expect(state.openSource).not.toHaveBeenCalled()
})

it('waits for a prepared popup provider and asks for a fresh click before opening sign-in', async () => {
  popupPreparation.enabled = true
  let finish!: () => void
  popupPreparation.prepare.mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve
    })
  )
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Connect Dropbox' }))
  expect(authenticate).not.toHaveBeenCalled()
  await act(async () => finish())
  const continueSignIn = page.getByRole('button', {
    name: 'Continue Dropbox sign-in'
  })
  await userEvent.click(continueSignIn)
  expect(authenticate).toHaveBeenCalledOnce()
  expect(popupPreparation.create).toHaveBeenCalledOnce()
})

it('clears the old source selection when a fresh account connection succeeds', async () => {
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Connect Dropbox' }))
  expect(state.openSource).toHaveBeenCalledOnce()
  expect(state.setSelectedFiles).toHaveBeenCalledWith([])
  expect(state.setTransferPlan).toHaveBeenCalledWith(null)
})

it('offers a safe way back that retains saved work rather than dismissing it', async () => {
  state.isResuming = true
  state.migrationPlan = { source: { adapter: 'dropbox' } }
  await mount()
  await expect
    .element(page.getByRole('heading', { name: 'Connect Dropbox to review.' }))
    .toBeVisible()
  await userEvent.click(page.getByRole('button', { name: 'Back to start' }))
  expect(state.leaveResume).toHaveBeenCalledOnce()
  expect(state.dismissIncompleteMigration).not.toHaveBeenCalled()
})

it('preserves the saved selection when reconnecting a checkpoint source', async () => {
  state.isResuming = true
  state.migrationPlan = { source: { adapter: 'dropbox' } }
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Connect Dropbox' }))
  expect(state.openSource).toHaveBeenCalledOnce()
  expect(state.setSelectedFiles).not.toHaveBeenCalled()
})

it('preserves the old selection and connection if authentication fails', async () => {
  authenticate.mockRejectedValue(new Error('denied'))
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Connect Dropbox' }))
  expect(state.openSource).not.toHaveBeenCalled()
  expect(state.setSelectedFiles).not.toHaveBeenCalled()
})

it('does not start account switching while a migration is executing', async () => {
  state.isExecuting = true
  await mount()
  // A disabled control takes no press, so the guard is the disabled state itself.
  await expect
    .element(page.getByRole('button', { name: 'Connect Dropbox' }))
    .toBeDisabled()
  expect(authenticate).not.toHaveBeenCalled()
})

it.each([false, true])(
  'does not change resume mode during pending source sign-in (resuming: %s)',
  async (resuming) => {
    state.isResuming = resuming
    state.hasIncompleteMigration = true
    state.sourceProvider = null
    if (resuming) state.migrationPlan = { source: { adapter: 'dropbox' } }
    let finish!: (session: unknown) => void
    const pending = new Promise((resolve) => {
      finish = resolve
    })
    authenticate.mockReturnValue(pending)
    await mount()
    await userEvent.click(page.getByRole('button', { name: 'Connect Dropbox' }))
    try {
      const control = page
        .getByRole('button', {
          name: resuming ? 'Back to start' : 'Review saved import'
        })
        .element() as HTMLButtonElement
      expect(control.disabled).toBe(true)
      if (!resuming)
        expect(
          (
            page
              .getByRole('button', {
                name: 'Hide reminder'
              })
              .element() as HTMLButtonElement
          ).disabled
        ).toBe(true)
    } finally {
      await act(async () => {
        finish({
          accessToken: 'token',
          expiresAt: Date.now() + 3600000,
          scopes: []
        })
        await pending
      })
    }
  }
)

it('lets a closed sign-in window be cancelled without installing credentials', async () => {
  let signal: AbortSignal | undefined
  authenticate.mockImplementation((given: AbortSignal) => {
    signal = given
    return new Promise((_resolve, reject) =>
      given.addEventListener(
        'abort',
        () => reject(new DOMException('cancelled', 'AbortError')),
        { once: true }
      )
    )
  })
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Connect Dropbox' }))
  await expect
    .element(page.getByRole('button', { name: 'Cancel sign-in' }))
    .toBeVisible()
  await userEvent.click(page.getByRole('button', { name: 'Cancel sign-in' }))
  expect(signal?.aborted).toBe(true)
  expect(
    (
      page
        .getByRole('button', {
          name: 'Connect Dropbox'
        })
        .element() as HTMLButtonElement
    ).disabled
  ).toBe(false)
  expect(state.openSource).not.toHaveBeenCalled()
})

it('does not install credentials from a sign-in that finishes after leaving the source screen', async () => {
  let finish!: (session: unknown) => void
  const pending = new Promise((resolve) => {
    finish = resolve
  })
  authenticate.mockReturnValue(pending)
  const view = mount()
  await userEvent.click(page.getByRole('button', { name: 'Connect Dropbox' }))
  await (await view).unmount()
  await act(async () => {
    finish({
      accessToken: 'late-token',
      expiresAt: Date.now() + 3600000,
      scopes: []
    })
    await pending
  })
  expect(state.openSource).not.toHaveBeenCalled()
  expect(state.setSelectedFiles).not.toHaveBeenCalled()
})

it('releases a sign-in that never settles so another drive can be chosen', async () => {
  // Google's token client reports nothing when its window is closed.
  authenticate.mockReturnValue(new Promise(() => {}))
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Connect Dropbox' }))
  expect(
    (
      page
        .getByRole('button', { name: 'Connect Koofr' })
        .element() as HTMLButtonElement
    ).disabled
  ).toBe(true)
  await userEvent.click(page.getByRole('button', { name: 'Cancel sign-in' }))
  expect(
    (
      page
        .getByRole('button', { name: 'Connect Koofr' })
        .element() as HTMLButtonElement
    ).disabled
  ).toBe(false)
  expect(
    (
      page
        .getByRole('button', {
          name: 'Connect Dropbox'
        })
        .element() as HTMLButtonElement
    ).disabled
  ).toBe(false)
  expect(state.openSource).not.toHaveBeenCalled()
})

it('offers switching instead of making a connected drive look final', async () => {
  state.sourceProvider = { name: 'dropbox' }
  await mount()
  await expect
    .element(page.getByRole('heading', { name: 'Connected to Dropbox.' }))
    .toBeVisible()
  await expect
    .element(
      page.getByText(
        /Open this drive, or use a different one\. Your Sia app stays connected\./
      )
    )
    .toBeVisible()
  // Three controls: the settled state stays visible and both ways out of it are
  // offered.
  expect(
    (
      page
        .getByRole('button', {
          name: 'Connected to Dropbox'
        })
        .element() as HTMLButtonElement
    ).disabled
  ).toBe(true)
  await expect
    .element(
      page.getByRole('button', {
        name: 'Use a different drive instead of Dropbox'
      })
    )
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Disconnect from Dropbox' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Switch to Koofr' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Switch to Nextcloud' }))
    .toBeVisible()
})

it('drops the chosen drive without touching the Sia connection or saved imports', async () => {
  sessionStorage.setItem(
    'sozos.drive-session.dropbox',
    JSON.stringify({
      accessToken: 'live',
      expiresAt: Date.now() + 3600000,
      scopes: []
    })
  )
  state.sourceProvider = { name: 'dropbox' }
  await mount()
  await userEvent.click(
    page.getByRole('button', { name: 'Disconnect from Dropbox' })
  )
  expect(state.closeSource).toHaveBeenCalled()
  expect(state.setSelectedFiles).toHaveBeenCalledWith([])
  expect(state.setTransferPlan).toHaveBeenCalledWith(null)
  expect(authenticate).not.toHaveBeenCalled()
  // Signing out is what it says: the token this tab held is gone.
  expect(sessionStorage.getItem('sozos.drive-session.dropbox')).toBeNull()
})

it('leaves the drive without signing out of it', async () => {
  sessionStorage.setItem(
    'sozos.drive-session.dropbox',
    JSON.stringify({
      accessToken: 'live',
      expiresAt: Date.now() + 3600000,
      scopes: []
    })
  )
  state.sourceProvider = { name: 'dropbox', disconnect }
  await mount()
  await userEvent.click(
    page.getByRole('button', {
      name: 'Use a different drive instead of Dropbox'
    })
  )
  // The screen lets go of the drive and of the files it had listed, which belong
  // to it; the token stays, so coming back is a press and not a sign-in.
  expect(state.closeSource).toHaveBeenCalled()
  expect(state.setSelectedFiles).toHaveBeenCalledWith([])
  expect(state.setTransferPlan).toHaveBeenCalledWith(null)
  expect(sessionStorage.getItem('sozos.drive-session.dropbox')).not.toBeNull()
  expect(disconnect).not.toHaveBeenCalled()
})

it('keeps a saved import pinned to its own drive instead of offering a switch', async () => {
  state.sourceProvider = { name: 'dropbox' }
  state.isResuming = true
  state.migrationPlan = { source: { adapter: 'dropbox' } }
  await mount()
  await expect
    .element(page.getByRole('button', { name: /Use a different drive/ }))
    .not.toBeInTheDocument()
})

it('explains Google’s read-only ask before the consent screen, not after it', async () => {
  await mount()
  await userEvent.click(
    page.getByRole('button', { name: 'Connect Google Drive' })
  )
  const dialog = page.getByRole('dialog', {
    name: 'Before you connect Google Drive'
  })
  expect(dialog.element().textContent).toMatch(
    /See and download all your Google Drive files/
  )
  expect(dialog.element().textContent).toMatch(/cannot walk a folder/)
  expect(dialog.element().textContent).toMatch(/files you own/i)
  expect(dialog.element().textContent).toMatch(/nowhere but this tab/i)
  expect(authenticate).not.toHaveBeenCalled()
})

it('opens Google’s consent only from the explained step, and only once', async () => {
  authenticate.mockRejectedValueOnce(new Error('denied'))
  await mount()
  await userEvent.click(
    page.getByRole('button', { name: 'Connect Google Drive' })
  )
  await userEvent.click(
    page.getByRole('button', { name: 'Continue to Google' })
  )
  expect(authenticate).toHaveBeenCalledOnce()
  // Accepted once per tab: the next press goes straight to Google.
  await userEvent.click(
    page.getByRole('button', { name: 'Connect Google Drive' })
  )
  await expect
    .element(
      page.getByRole('dialog', { name: 'Before you connect Google Drive' })
    )
    .not.toBeInTheDocument()
  expect(authenticate).toHaveBeenCalledTimes(2)
})

it('opens Google’s consent from the explained step without asking for a second button', async () => {
  authenticate.mockRejectedValueOnce(new Error('denied'))
  await mount()
  await userEvent.click(
    page.getByRole('button', { name: 'Connect Google Drive' })
  )
  // Reading the explanation is the wait for Google's script, so the button that
  // follows can open the popup inside its own click.
  await vi.waitFor(() => expect(googleScript.loaded).toBe(true))
  await userEvent.click(
    page.getByRole('button', { name: 'Continue to Google' })
  )
  expect(authenticate).toHaveBeenCalledOnce()
  await expect
    .element(page.getByRole('button', { name: /Continue .*sign-in/i }))
    .not.toBeInTheDocument()
})

it('leaves Google unopened when the explanation is dismissed', async () => {
  await mount()
  await userEvent.click(
    page.getByRole('button', { name: 'Connect Google Drive' })
  )
  await userEvent.click(page.getByRole('button', { name: 'Cancel' }))
  expect(authenticate).not.toHaveBeenCalled()
  await expect
    .element(
      page.getByRole('dialog', { name: 'Before you connect Google Drive' })
    )
    .not.toBeInTheDocument()
})

it('re-enters the drive this tab already signed into instead of asking again', async () => {
  sessionStorage.setItem(
    'sozos.drive-session.dropbox',
    JSON.stringify({
      accessToken: 'kept-token',
      expiresAt: Date.now() + 3600_000,
      scopes: ['files.read']
    })
  )
  await mount()
  expect(restoreSession).toHaveBeenCalledWith(
    expect.objectContaining({ accessToken: 'kept-token' })
  )
  // The token that was restored is the token the session is opened with: a provider
  // and an account from two different places do not make a connection.
  expect(state.openSource).toHaveBeenCalledWith({
    provider: expect.objectContaining({ name: 'dropbox' }),
    auth: expect.objectContaining({ accessToken: 'kept-token' })
  })
  // No popup and no consent screen: the tab already has what it needs.
  expect(authenticate).not.toHaveBeenCalled()
  sessionStorage.clear()
})

it('forgets every drive sign-in when the drive is dropped', async () => {
  state.sourceProvider = { name: 'dropbox' }
  for (const provider of ['dropbox', 'google-drive'])
    sessionStorage.setItem(
      `sozos.drive-session.${provider}`,
      JSON.stringify({
        accessToken: 'kept-token',
        expiresAt: Date.now() + 3600_000,
        scopes: []
      })
    )
  await mount()
  await userEvent.click(
    page.getByRole('button', { name: 'Disconnect from Dropbox' })
  )
  // A token for a provider this tab is no longer using is access nobody kept.
  expect(sessionStorage.getItem('sozos.drive-session.dropbox')).toBeNull()
  expect(sessionStorage.getItem('sozos.drive-session.google-drive')).toBeNull()
})

it('asks the provider to forget its own cache, not just our session store', async () => {
  state.sourceProvider = { name: 'dropbox', disconnect }
  sessionStorage.setItem(
    'sozos.drive-session.dropbox',
    JSON.stringify({
      accessToken: 'kept-token',
      expiresAt: Date.now() + 3600_000,
      scopes: []
    })
  )
  await mount()
  await userEvent.click(
    page.getByRole('button', { name: 'Disconnect from Dropbox' })
  )
  // The app's store is only half of it: a provider library's own cache (MSAL) would
  // otherwise restore the account the person just disconnected.
  expect(disconnect).toHaveBeenCalledOnce()
  expect(sessionStorage.getItem('sozos.drive-session.dropbox')).toBeNull()
})

it('leaves the page for Microsoft and writes down where the press happened', async () => {
  await mount()
  await act(async () => {
    await page.getByRole('button', { name: 'Connect OneDrive' }).click()
  })
  // No window, no second press: the drive sends the tab to Microsoft, so what
  // the returning load needs is written before anything leaves.
  expect(completeSignIn).not.toHaveBeenCalled()
  expect(authenticate).toHaveBeenCalledOnce()
  expect(JSON.parse(sessionStorage.getItem('sozos.returning-drive')!)).toEqual({
    name: 'onedrive',
    route: '#/connect'
  })
})

it('connects the drive whose sign-in finished on the way back', async () => {
  rememberReturningDrive('onedrive', '#/connect')
  history.replaceState(null, '', '/#code=synthetic-code&state=synthetic-state')
  completeSignIn.mockResolvedValue({
    accessToken: 'from-redirect',
    expiresAt: Date.now() + 3600_000,
    scopes: []
  })
  await completeReturningSignIn()
  // The answer is out of the address bar before the app draws: the router would
  // otherwise read Microsoft's `#code` as a screen.
  expect(window.location.href).toBe(`${window.location.origin}/#/connect`)
  await mount()
  await vi.waitFor(() =>
    expect(state.openSource).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: expect.objectContaining({ name: 'onedrive' }),
        auth: expect.objectContaining({ accessToken: 'from-redirect' })
      })
    )
  )
  // The provider is handed the session it came back with, not just the card: a
  // drive installed without its token answers the first read as nobody.
  expect(restoreSession).toHaveBeenCalledWith(
    expect.objectContaining({ accessToken: 'from-redirect' })
  )
  expect(sessionStorage.getItem('sozos.returning-drive')).toBeNull()
})

it('puts the address bar back even when the drive refuses the answer', async () => {
  rememberReturningDrive('onedrive', '#/connect')
  history.replaceState(null, '', '/#error=access_denied&state=synthetic-state')
  completeSignIn.mockRejectedValue(
    new Error(
      'The Microsoft sign-in page was left before it finished. Try connecting again.'
    )
  )
  await expect(completeReturningSignIn()).rejects.toThrow(
    /was left before it finished/i
  )
  // A refusal is still not a route: Microsoft's answer leaves the address bar
  // either way, or the router reads `#error=…` as a screen.
  expect(window.location.href).toBe(`${window.location.origin}/#/connect`)
  // Nothing finished, so nothing waits for the app to draw it.
  expect(takeCompletedSignIn()).toBeNull()
})

it('renews a lapsed OneDrive token from its cached account instead of asking again', async () => {
  sessionStorage.setItem(
    'sozos.drive-session.onedrive',
    JSON.stringify({
      accessToken: 'stale',
      expiresAt: Date.now() - 1000,
      scopes: []
    })
  )
  renew.mockResolvedValue({
    accessToken: 'fresh',
    expiresAt: Date.now() + 3600_000,
    scopes: []
  })
  await mount()
  await vi.waitFor(() =>
    expect(state.openSource).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: expect.objectContaining({ accessToken: 'fresh' })
      })
    )
  )
  // The renewed token is what a later reload sees, not the lapsed one.
  expect(
    JSON.parse(sessionStorage.getItem('sozos.drive-session.onedrive')!)
      .accessToken
  ).toBe('fresh')
})

it('asks for a sign-in when the cached account cannot renew either', async () => {
  sessionStorage.setItem(
    'sozos.drive-session.onedrive',
    JSON.stringify({
      accessToken: 'stale',
      expiresAt: Date.now() - 1000,
      scopes: []
    })
  )
  renew.mockRejectedValue(
    new Error('Your OneDrive access expired. Reconnect OneDrive to continue.')
  )
  await mount()
  await vi.waitFor(() =>
    expect(sessionStorage.getItem('sozos.drive-session.onedrive')).toBeNull()
  )
  expect(state.openSource).not.toHaveBeenCalled()
})

it('keeps the Sia session out of browser storage entirely', async () => {
  // The app key is root authority; a drive token is a bearer credential, and only it
  // survives a reload.
  for (const provider of ['gdrive', 'dropbox', 'onedrive']) {
    const raw = sessionStorage.getItem(`sozos.drive-session.${provider}`)
    expect(raw ?? '').not.toMatch(/appKey|phrase|seed/i)
  }
  expect(sessionStorage.getItem('sozos.drive-session.dropbox')).toBeNull()
})

it('keeps the way out of a sign-in that follows an expired one', async () => {
  sessionStorage.setItem(
    'sozos.drive-session.google-drive',
    JSON.stringify({
      accessToken: 'stale',
      expiresAt: Date.now() - 1000,
      scopes: []
    })
  )
  googleRenew.mockRejectedValue(
    new Error('Your Google Drive sign-in has expired.')
  )
  // A window that never answers: the only way out is the cancel the connecting
  // card carries, so that card has to be the one on screen.
  authenticate.mockImplementation(() => new Promise(() => {}))
  await mount()
  await vi.waitFor(() => expect(googleRenew).toHaveBeenCalled())
  await expect
    .element(page.getByText('Your sign-in expired. Connect again to continue.'))
    .toBeVisible()
  await userEvent.click(
    page.getByRole('button', { name: 'Connect Google Drive' })
  )
  await userEvent.click(
    page.getByRole('button', { name: 'Continue to Google' })
  )
  await expect
    .element(page.getByRole('button', { name: 'Cancel sign-in' }))
    .toBeVisible()
})

it('renews an expired Google token silently, and asks for a click when that fails', async () => {
  sessionStorage.setItem(
    'sozos.drive-session.google-drive',
    JSON.stringify({
      accessToken: 'stale',
      expiresAt: Date.now() - 1000,
      scopes: []
    })
  )
  // Google Identity Services would open a window from inside the request. On a
  // mount nobody clicked, the request must be silent-only.
  googleRenew.mockImplementation(async () => {
    expect(googleInteractive).toHaveBeenLastCalledWith(false)
    throw new Error('Your Google Drive sign-in has expired.')
  })
  await mount()
  await vi.waitFor(() => expect(googleRenew).toHaveBeenCalled())
  expect(googleInteractive).toHaveBeenCalledWith(false)
  // The gate is lifted again, so the click that follows can ask.
  expect(googleInteractive).toHaveBeenLastCalledWith(true)
  expect(sessionStorage.getItem('sozos.drive-session.google-drive')).toBeNull()
  expect(state.openSource).not.toHaveBeenCalled()
  await expect
    .element(page.getByText('Your sign-in expired. Connect again to continue.'))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Connect Google Drive' }))
    .toBeVisible()
})
