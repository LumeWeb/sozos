import { afterEach, expect, it, vi } from 'vitest'
import { AccountMode } from '@/target-registry'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { DestinationCard } from '@/components/steps/destination/DestinationCard'
import { registerAllPlugins } from '@/plugins'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'

const boundary = vi.hoisted(() => ({
  generate: vi.fn(
    async () => 'one two three four five six seven eight nine ten eleven twelve'
  ),
  begin: vi.fn(async () => 'https://provider.example/approve'),
  wait: vi.fn(async () => {}),
  finish: vi.fn(async () => {}),
  cancel: vi.fn(async () => {}),
  leaveResume: vi.fn(async () => {}),
  resuming: false,
  destinationWriter: null as null | { getAppMeta: () => { name: string } },
  plan: null as null | { destination: { deployment: string } }
}))
vi.mock('@/context', () => ({
  useMigration: () => ({
    destinationWriter: boundary.destinationWriter,
    generateRecoveryPhrase: boundary.generate,
    beginTargetAccess: boundary.begin,
    waitForTargetApproval: boundary.wait,
    completeTargetAccess: boundary.finish,
    cancelTargetAccess: boundary.cancel,
    leaveResume: boundary.leaveResume,
    isResuming: boundary.resuming,
    sourceProvider: null,
    migrationPlan: boundary.plan
  })
}))
registerAllPlugins()

/** Long enough for a late answer to have been committed and painted. */
const SETTLE_MS = 50

/** A row in the storage-provider group; the destination app carries the same name. */
function providerRow(name: RegExp) {
  return page
    .getByRole('group', { name: 'Storage providers' })
    .getByRole('button', { name })
}

afterEach(async () => {
  await Promise.resolve()
  vi.clearAllMocks()
  vi.restoreAllMocks()
  boundary.wait.mockReset()
  boundary.wait.mockResolvedValue(undefined)
  boundary.resuming = false
  boundary.destinationWriter = null
  boundary.plan = null
})

it('returns from destination reconnect without dismissing the saved import', async () => {
  boundary.resuming = true
  await render(
    <MemoryRouter initialEntries={['/connect']}>
      <Routes>
        <Route path="/" element={<h1>Start</h1>} />
        <Route path="/connect" element={<DestinationCard />} />
      </Routes>
    </MemoryRouter>
  )
  await userEvent.click(page.getByRole('button', { name: 'Back to start' }))
  expect(boundary.leaveResume).toHaveBeenCalledOnce()
  expect(boundary.cancel).not.toHaveBeenCalled()
  await expect
    .element(page.getByRole('heading', { name: 'Start' }))
    .toBeVisible()
})

it('reconnects a saved import to the provider it was saved with', async () => {
  boundary.resuming = true
  boundary.plan = { destination: { deployment: 'https://indexer.example' } }
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  // The saved deployment answers, not the provider a new import starts on, and the
  // screen says which provider that is instead of offering a choice it cannot take.
  await expect
    .element(
      page.getByText(
        'This import goes to indexer.example, the provider it was saved with.'
      )
    )
    .toBeVisible()
  expect(
    providerRow(/Sia Storage/i)
      .element()
      .hasAttribute('disabled')
  ).toBe(true)
  await userEvent.click(
    page.getByRole('button', { name: 'Use an existing account' })
  )
  await userEvent.click(page.getByRole('button', { name: /Request approval/i }))
  expect(boundary.begin).toHaveBeenCalledWith(
    'sia-storage',
    'https://indexer.example',
    AccountMode.Existing
  )
})

it('shows only registered app choices, provider requirements and existing-account approval in a separate tab', async () => {
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  await expect
    .element(page.getByRole('heading', { name: 'Choose a Sia app.' }))
    .toBeVisible()
  await expect.element(page.getByText(/free account/i)).toBeVisible()
  await expect.element(page.getByText(/paid account/i)).toBeVisible()
  await expect
    .element(page.getByText(/example accounts/i))
    .not.toBeInTheDocument()
  await userEvent.click(providerRow(/Sia Storage/i))
  await userEvent.click(
    page.getByRole('button', { name: /Use an existing account/i })
  )
  await expect
    .element(
      page.getByText(
        'Approve this app with your storage provider first. Then return here to enter the recovery words for the account you approved.'
      )
    )
    .toBeVisible()
  await userEvent.click(page.getByRole('button', { name: /Request approval/i }))
  expect(boundary.begin).toHaveBeenCalledWith(
    'sia-storage',
    'https://sia.storage',
    AccountMode.Existing
  )
  await expect
    .element(page.getByRole('button', { name: 'Open approval in new tab' }))
    .toBeVisible()
  await expect
    .element(page.getByTitle('Storage provider approval'))
    .not.toBeInTheDocument()
  vi.spyOn(window, 'open').mockReturnValue({
    opener: window,
    location: { replace: vi.fn() },
    focus: vi.fn()
  } as unknown as Window)
  await userEvent.click(
    page.getByRole('button', { name: 'Open approval in new tab' })
  )
  expect(boundary.wait).toHaveBeenCalledOnce()
  await userEvent.type(
    await page.getByRole('textbox', { name: /Recovery words/i }),
    'saved recovery words'
  )
  await userEvent.click(page.getByRole('button', { name: /Connect app/i }))
  expect(boundary.finish).toHaveBeenCalledWith('saved recovery words')
})

it('opens with Pinner already chosen as the storage provider', async () => {
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  expect(
    providerRow(/Pinner/i)
      .element()
      .getAttribute('aria-pressed')
  ).toBe('true')
  expect(
    providerRow(/Sia Storage/i)
      .element()
      .getAttribute('aria-pressed')
  ).toBe('false')
})

it('holds one chosen row at a time: a custom indexer and a named one exclude each other', async () => {
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  // Pinner is chosen on arrival. Choosing the custom row has to end that choice,
  // or two rows are pressed and the account actions sit between them.
  expect(
    providerRow(/Pinner/i)
      .element()
      .getAttribute('aria-pressed')
  ).toBe('true')
  await userEvent.click(providerRow(/Custom indexer/i))
  expect(
    providerRow(/Custom indexer/i)
      .element()
      .getAttribute('aria-pressed')
  ).toBe('true')
  expect(
    providerRow(/Pinner/i)
      .element()
      .getAttribute('aria-pressed')
  ).toBe('false')
  expect(
    providerRow(/Sia Storage/i)
      .element()
      .getAttribute('aria-pressed')
  ).toBe('false')
  // And the other way round, with the field gone because its row is not chosen.
  await userEvent.click(providerRow(/Sia Storage/i))
  expect(
    providerRow(/Sia Storage/i)
      .element()
      .getAttribute('aria-pressed')
  ).toBe('true')
  expect(
    providerRow(/Custom indexer/i)
      .element()
      .getAttribute('aria-pressed')
  ).toBe('false')
  await expect
    .element(page.getByRole('textbox', { name: 'Indexer address' }))
    .not.toBeInTheDocument()
})

it('reads the address as it is typed, and names why one cannot be used', async () => {
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  await userEvent.click(providerRow(/Custom indexer/i))
  const field = page.getByRole('textbox', { name: 'Indexer address' })
  const existing = page.getByRole('button', {
    name: /Use an existing account/i
  })
  // No key press applies it: the row names the indexer the moment the field does.
  await userEvent.type(field, 'sia.example')
  expect(existing.element().hasAttribute('disabled')).toBe(false)
  expect(providerRow(/Custom indexer/i).element().textContent).toContain(
    'sia.example'
  )
  // An address the app cannot use leaves the row with nothing to approve against,
  // and says why instead of asking for a key press.
  await userEvent.clear(field)
  await userEvent.type(field, 'http://sia.example')
  expect(existing.element().hasAttribute('disabled')).toBe(true)
  expect(page.getByRole('alert').element().textContent).toMatch(/https/i)
  await userEvent.clear(field)
  await userEvent.type(field, 'other.example')
  expect(existing.element().hasAttribute('disabled')).toBe(false)
})

it('takes a custom indexer and assumes https when the scheme is left out', async () => {
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  await expect
    .element(page.getByRole('textbox', { name: 'Indexer address' }))
    .not.toBeInTheDocument()
  await userEvent.click(providerRow(/Custom indexer/i))
  // The field appears once the row is chosen, and it has no endpoint to approve
  // against until it names one.
  expect(
    page
      .getByRole('button', { name: /Use an existing account/i })
      .element()
      .hasAttribute('disabled')
  ).toBe(true)
  // The scheme is the app's to add, and the field says so before anything is
  // typed into it.
  await expect.element(page.getByText('https://')).toBeVisible()
  await userEvent.type(
    page.getByRole('textbox', { name: 'Indexer address' }),
    'sia.example'
  )
  await userEvent.click(
    page.getByRole('button', { name: /Use an existing account/i })
  )
  await userEvent.click(page.getByRole('button', { name: /Request approval/i }))
  expect(boundary.begin).toHaveBeenCalledWith(
    'sia-storage',
    'https://sia.example',
    AccountMode.Existing
  )
})

it('keeps the chosen indexer when its own row is pressed again', async () => {
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  const row = providerRow(/Custom indexer/i)
  await userEvent.click(row)
  await userEvent.type(
    page.getByRole('textbox', { name: 'Indexer address' }),
    'sia.example'
  )
  const existing = page.getByRole('button', {
    name: /Use an existing account/i
  })
  expect(existing.element().hasAttribute('disabled')).toBe(false)
  // Pressing the answer a second time is not a way to take it back: the address is
  // still in the field, so it still names the indexer to approve against.
  await userEvent.click(row)
  expect(existing.element().hasAttribute('disabled')).toBe(false)
  expect(row.element().getAttribute('aria-pressed')).toBe('true')
  expect(row.element().textContent).toContain('sia.example')
})

it('starts waiting only after the external approval tab opens and advances when the provider responds', async () => {
  let approve!: () => void
  boundary.wait.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        approve = resolve
      })
  )
  const popup = {
    opener: window,
    location: { replace: vi.fn() },
    focus: vi.fn(),
    close: vi.fn()
  }
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  await userEvent.click(providerRow(/Sia Storage/i))
  await userEvent.click(
    page.getByRole('button', { name: 'Use an existing account' })
  )
  await userEvent.click(page.getByRole('button', { name: 'Request approval' }))
  await expect
    .element(page.getByRole('heading', { name: 'Approve Sia Storage' }))
    .toBeVisible()
  expect(boundary.wait).not.toHaveBeenCalled()
  await userEvent.click(
    page.getByRole('button', { name: 'Open approval in new tab' })
  )
  expect(popup.opener).toBeNull()
  expect(popup.location.replace).toHaveBeenCalledWith(
    'https://provider.example/approve'
  )
  expect(boundary.wait).toHaveBeenCalledOnce()
  expect(page.getByRole('status').element().textContent).toContain(
    'Waiting for approval'
  )
  await userEvent.click(
    page.getByRole('button', { name: 'Open approval page again' })
  )
  expect(boundary.wait).toHaveBeenCalledOnce()
  approve()
  await expect
    .element(
      page.getByRole('heading', {
        name: 'Finish connecting Sia Storage'
      })
    )
    .toBeVisible()
})

it('waits while an allowed provider is embedded and does not restart waiting when opening its tab fallback', async () => {
  boundary.wait.mockImplementationOnce(() => new Promise<void>(() => {}))
  const popup = {
    opener: window,
    location: { replace: vi.fn() },
    focus: vi.fn(),
    close: vi.fn()
  }
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  await userEvent.click(providerRow(/Pinner/i))
  await userEvent.click(
    page.getByRole('button', { name: 'Use an existing account' })
  )
  await userEvent.click(page.getByRole('button', { name: 'Request approval' }))
  await expect
    .element(page.getByTitle('Storage provider approval'))
    .toBeVisible()
  expect(page.getByRole('status').element().textContent).toContain(
    'Waiting for approval'
  )
  expect(boundary.wait).toHaveBeenCalledOnce()
  // A late answer from an earlier card in this file can settle here, so the claim
  // is about this press: opening the fallback tab adds no wait of its own.
  const waits = boundary.wait.mock.calls.length
  const cancels = boundary.cancel.mock.calls.length
  await userEvent.click(page.getByRole('button', { name: 'Open in new tab' }))
  await expect
    .element(page.getByTitle('Storage provider approval'))
    .not.toBeInTheDocument()
  expect(boundary.wait).toHaveBeenCalledTimes(waits)
  await userEvent.click(page.getByRole('button', { name: 'Cancel connection' }))
  expect(boundary.cancel).toHaveBeenCalledTimes(cancels + 1)
})

it('does not wait when the browser blocks an external approval tab', async () => {
  vi.spyOn(window, 'open').mockReturnValue(null)
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  await userEvent.click(providerRow(/Sia Storage/i))
  await userEvent.click(
    page.getByRole('button', { name: 'Use an existing account' })
  )
  await userEvent.click(page.getByRole('button', { name: 'Request approval' }))
  await userEvent.click(
    page.getByRole('button', { name: 'Open approval in new tab' })
  )
  expect(page.getByRole('alert').element().textContent).toMatch(/blocked.*tab/i)
  expect(boundary.wait).not.toHaveBeenCalled()
})

it('does not report a failure from an attempt the person abandoned', async () => {
  let refuse!: (cause: Error) => void
  boundary.generate.mockImplementationOnce(
    () =>
      new Promise<string>((_resolve, reject) => {
        refuse = reject
      })
  )
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  await userEvent.click(providerRow(/Sia Storage/i))
  await userEvent.click(page.getByRole('button', { name: 'Create new access' }))
  await userEvent.click(page.getByRole('button', { name: 'Back to choices' }))
  refuse(new Error('Recovery words could not be made'))
  // A late answer is a commit that has not happened yet, so this waits one turn
  // long enough for React to have painted it if it were coming. An absence
  // assertion alone resolves before that turn and would pass either way.
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
  expect(document.body.textContent).toContain('Create new access')
  expect(document.body.textContent).not.toContain(
    'Recovery words could not be made'
  )
})

it('ignores a late approval response after cancelling the connection', async () => {
  let approve!: () => void
  boundary.wait.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        approve = resolve
      })
  )
  vi.spyOn(window, 'open').mockReturnValue({
    opener: null,
    location: { replace: vi.fn() },
    focus: vi.fn()
  } as unknown as Window)
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  await userEvent.click(providerRow(/Sia Storage/i))
  await userEvent.click(
    page.getByRole('button', { name: 'Use an existing account' })
  )
  await userEvent.click(page.getByRole('button', { name: 'Request approval' }))
  await userEvent.click(
    page.getByRole('button', { name: 'Open approval in new tab' })
  )
  await userEvent.click(page.getByRole('button', { name: 'Cancel connection' }))
  approve()
  await expect
    .element(page.getByRole('button', { name: 'Use an existing account' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('heading', { name: /Finish connecting/i }))
    .not.toBeInTheDocument()
})

it('copies generated recovery words without treating the clipboard as a saved backup', async () => {
  const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText }
  })
  try {
    await render(
      <MemoryRouter>
        <DestinationCard />
      </MemoryRouter>
    )
    await userEvent.click(
      page.getByRole('button', { name: 'Create new access' })
    )
    await page.getByText(
      'one two three four five six seven eight nine ten eleven twelve'
    )
    await userEvent.click(
      page.getByRole('button', { name: 'Copy recovery words' })
    )
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      'one two three four five six seven eight nine ten eleven twelve'
    )
    expect((await page.getByRole('status')).element().textContent).toMatch(
      /copied.*save/i
    )
    expect(
      page
        .getByRole('checkbox', { name: /I saved these recovery words/i })
        .element()
        .getAttribute('aria-checked')
    ).toBe('false')
    expect(
      page
        .getByRole('button', { name: 'Request approval' })
        .element()
        .hasAttribute('disabled')
    ).toBe(true)
  } finally {
    if (previous) Object.defineProperty(navigator, 'clipboard', previous)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})

it('offers manual copying when browser clipboard access fails', async () => {
  const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }
  })
  try {
    await render(
      <MemoryRouter>
        <DestinationCard />
      </MemoryRouter>
    )
    await userEvent.click(
      page.getByRole('button', { name: 'Create new access' })
    )
    await page.getByText(
      'one two three four five six seven eight nine ten eleven twelve'
    )
    await userEvent.click(
      page.getByRole('button', { name: 'Copy recovery words' })
    )
    expect((await page.getByRole('alert')).element().textContent).toMatch(
      /select and copy.*manually/i
    )
    await expect
      .element(page.getByRole('button', { name: 'Copy recovery words' }))
      .toBeVisible()
    expect(
      page
        .getByRole('checkbox', { name: /I saved these recovery words/i })
        .element()
        .getAttribute('aria-checked')
    ).toBe('false')
  } finally {
    if (previous) Object.defineProperty(navigator, 'clipboard', previous)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})

it('requires saving generated words before creating access and keeps a separate-tab fallback for embedded approval', async () => {
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  await userEvent.click(providerRow(/Pinner/i))
  await userEvent.click(
    page.getByRole('button', { name: /Create new access/i })
  )
  expect(boundary.generate).toHaveBeenCalledWith('https://sia.pinner.xyz')
  await expect
    .element(
      page.getByText(
        /one two three four five six seven eight nine ten eleven twelve/
      )
    )
    .toBeVisible()
  expect(
    page
      .getByRole('button', { name: /Request approval/i })
      .element()
      .hasAttribute('disabled')
  ).toBe(true)
  await userEvent.click(
    page.getByRole('checkbox', { name: /I saved these recovery words/i })
  )
  let approve!: () => void
  boundary.wait.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        approve = resolve
      })
  )
  await userEvent.click(page.getByRole('button', { name: /Request approval/i }))
  expect(boundary.begin).toHaveBeenCalledWith(
    'sia-storage',
    'https://sia.pinner.xyz',
    AccountMode.Create
  )
  const frame = await page.getByTitle('Storage provider approval')
  expect(frame.element().getAttribute('sandbox')).toContain(
    'allow-top-navigation-by-user-activation'
  )
  expect(frame.element().getAttribute('referrerpolicy')).toBe('no-referrer')
  await expect
    .element(page.getByRole('button', { name: 'Open in new tab' }))
    .toBeVisible()
  approve()
  await userEvent.click(page.getByRole('button', { name: /Connect app/i }))
  expect(boundary.finish).toHaveBeenCalledWith(
    'one two three four five six seven eight nine ten eleven twelve'
  )
})

it('retires a pending approval before leaving the account step', async () => {
  await render(
    <MemoryRouter initialEntries={['/connect']}>
      <Routes>
        <Route path="/" element={<h1>Welcome back</h1>} />
        <Route path="/connect" element={<DestinationCard />} />
      </Routes>
    </MemoryRouter>
  )
  await userEvent.click(providerRow(/Sia Storage/i))
  await userEvent.click(
    page.getByRole('button', { name: 'Use an existing account' })
  )
  await userEvent.click(page.getByRole('button', { name: 'Request approval' }))
  await page.getByRole('button', { name: 'Open approval in new tab' })
  // Approval is a dialog over the card now, so leaving it is closing the dialog.
  await userEvent.keyboard('{Escape}')
  expect(boundary.cancel).toHaveBeenCalledOnce()
  await expect
    .element(page.getByRole('button', { name: 'Open approval in new tab' }))
    .not.toBeInTheDocument()
})

it('retires a pending approval when browser history leaves the account route', async () => {
  const view = await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  await userEvent.click(providerRow(/Sia Storage/i))
  await userEvent.click(
    page.getByRole('button', { name: 'Use an existing account' })
  )
  await userEvent.click(page.getByRole('button', { name: 'Request approval' }))
  await page.getByRole('button', { name: 'Open approval in new tab' })
  await view.unmount()
  await Promise.resolve()
  expect(boundary.cancel).toHaveBeenCalledOnce()
})

it('does not offer another account while an app is already connected', async () => {
  boundary.destinationWriter = { getAppMeta: () => ({ name: 'Sia Storage' }) }
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  await expect.element(page.getByText('App connected')).toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Create new access' }))
    .not.toBeInTheDocument()
  await expect
    .element(page.getByRole('button', { name: 'Use an existing account' }))
    .not.toBeInTheDocument()
  await expect
    .element(page.getByRole('button', { name: 'Choose another app' }))
    .toBeVisible()
})

it('offers only the existing identity on saved-transfer reconnect', async () => {
  boundary.resuming = true
  await render(
    <MemoryRouter>
      <DestinationCard />
    </MemoryRouter>
  )
  await expect
    .element(page.getByRole('button', { name: /Use an existing account/i }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: /Create new access/i }))
    .not.toBeInTheDocument()
})
