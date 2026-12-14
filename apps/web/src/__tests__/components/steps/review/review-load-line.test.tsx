import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { createTransferStorage } from '@sozos/persist'
import type * as persist from '@sozos/persist'
import type { CloudProvider } from '@sozos/cloud'
import type {
  AuthSession,
  EndpointBinding,
  FileResource
} from '@sozos/contracts'
import { TransferCoordinator, browserJobLease } from '@sozos/transfer'
import { SiaStorageWriter } from '@sozos/sia-storage'
import { MigrationProvider, useMigration } from '@/context'
import { ReviewDialog } from '@/components/steps/review/ReviewDialog'
import { installTestLocks } from '@/__tests__/test-utils/locks'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'
import { act } from '@/__tests__/test-utils/act'

vi.mock('@sozos/persist', async (importOriginal) => {
  const actual = await importOriginal<typeof persist>()
  const storage = await actual.createTransferStorage('test')
  return {
    ...actual,
    createTransferStorage: async () => ({
      ...storage,
      dispose: async () => {}
    })
  }
})

const sourceBinding: EndpointBinding = {
  adapter: 'source',
  deployment: 'https://source.invalid',
  principal: 'reader',
  namespace: 'drive',
  root: 'root'
}
const destination: EndpointBinding = {
  adapter: 'target',
  deployment: 'https://target.invalid',
  principal: 'writer',
  namespace: 'app',
  root: 'objects'
}
const session: AuthSession = {
  accessToken: 'synthetic',
  scopes: [],
  expiresAt: 1
}
const file: FileResource = {
  id: 'A',
  name: 'A',
  path: '/A',
  size: 1 as FileResource['size'],
  modifiedTime: 1,
  mimeType: 'text/plain',
  parentId: 'root'
}

let context: ReturnType<typeof useMigration>
function Probe() {
  context = useMigration()
  return null
}
function ReadyReview() {
  const { engine } = useMigration()
  return engine ? <ReviewDialog open onOpenChange={() => {}} /> : null
}
let restore: (() => void) | undefined

afterEach(async () => {
  restore?.()
  await (await createTransferStorage('test')).clear()
})

it('says it is reading on its own first load, not only on a press', async () => {
  let release!: (binding: EndpointBinding) => void
  const pending = new Promise<EndpointBinding>((resolve) => {
    release = resolve
  })
  const source = {
    name: 'source',
    capabilities: { supportsRangeRequests: false },
    describe: vi.fn(() => pending),
    getMetadata: vi.fn(async () => file),
    readFile: vi.fn()
  } as unknown as CloudProvider
  const target = new SiaStorageWriter()
  vi.spyOn(target, 'describe').mockResolvedValue(destination)
  vi.spyOn(target, 'inspectExisting').mockResolvedValue([])
  const engine = new TransferCoordinator(
    await createTransferStorage('test'),
    browserJobLease
  )
  await render(
    <MemoryRouter>
      <MigrationProvider>
        <Probe />
        <ReadyReview />
      </MigrationProvider>
    </MemoryRouter>
  )
  restore = installTestLocks()
  await act(async () => {
    context.openSource({ provider: source, auth: session })
    context.openDestination({
      writer: target,
      sdk: { writePacked: vi.fn() },
      engine
    })
    context.setSelectedFiles([file])
  })

  // The dialog is open and its own read has not finished: the line it will use
  // for a press states what it is reading now, in the same place.
  const line = await vi.waitFor(() => {
    const found = document.querySelector('[data-slot="review-activity"]')
    expect(found).not.toBeNull()
    return found as HTMLElement
  })
  expect(line.textContent).toContain('Preparing your review')
  expect(line.textContent).toContain('1 selected file')

  await act(async () => {
    release(sourceBinding)
    await Promise.resolve()
  })
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="review-activity"]')).toBeNull()
  )
  // Nothing here can be copied — the source returns no bytes for the only selected
  // file — so the review's press is the one that closes it, not the one that starts.
  await expect
    .element(page.getByRole('button', { name: 'Finish review' }))
    .toBeVisible()
})
