import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import {
  ItemState,
  SelectionKind,
  PlanMechanism,
  Placement
} from '@sozos/contracts'
import type { ByteTransferPlan } from '@sozos/contracts'
import { START_REFUSALS } from '@/context/migration/start-refusal'
import { ReviewDialog } from '@/components/steps/review/ReviewDialog'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

/**
 * A disabled button says what to fix.
 *
 * The start's answer comes from the context, which knows the sessions; the screen
 * holds no second opinion about them. A refusal the context reports is on screen
 * as its own sentence, and the button that would spend it is disabled: the two are
 * one fact read twice.
 */

const store = vi.hoisted(() => ({
  reason: null as string | null
}))

vi.mock('@/context', () => ({
  useMigration: () => ({
    sourceProvider: { name: 'synthetic' },
    destinationWriter: {
      describe: async () => ({}),
      getAppMeta: () => ({ name: 'sozos' })
    },
    selectedFiles: [],
    engine: { isActive: () => false },
    isResuming: true,
    isPreviewResuming: false,
    migrationPlan: plan(),
    setTransferPlan: vi.fn(),
    prepareMigration: vi.fn(async () => {}),
    startMigration: vi.fn(async () => {}),
    finishReview: vi.fn(async () => {}),
    setImportSpace: vi.fn(),
    startAnswer: store.reason
      ? { ok: false, reason: store.reason }
      : { ok: true }
  })
}))

vi.mock('@/components/steps/review/review-choices', () => ({
  useReviewChoices: () => ({
    unresolved: [],
    skipped: [],
    replaced: [],
    versioned: [],
    stale: [],
    capabilities: { replace: true, version: true },
    busy: false,
    error: null,
    notice: null,
    decisionFor: () => 'none',
    choose: vi.fn(async () => {}),
    chooseAll: vi.fn(async () => {})
  })
}))

vi.mock('@/components/steps/review/use-destination-inventory', () => ({
  useDestinationInventory: () => ({
    state: 'ready',
    matches: [],
    error: null,
    version: 0,
    refresh: vi.fn(async () => {})
  })
}))

vi.mock('@/components/steps/review/use-review-run', () => ({
  useReviewRun: ({ ready }: { ready: boolean }) => ({
    busy: false,
    error: null,
    begin: vi.fn(),
    complete: vi.fn(),
    ready
  })
}))

const binding = {
  adapter: 'source',
  deployment: 'https://drive.invalid',
  principal: 'reader',
  namespace: 'drive',
  root: 'root'
}

function plan(): ByteTransferPlan {
  return {
    id: 'plan',
    items: [
      {
        id: 'item-0',
        state: ItemState.Pending,
        retryCount: 0,
        selection: {
          kind: SelectionKind.File,
          file: {
            id: 'file-0',
            name: 'file-0.jpg',
            path: '/file-0.jpg',
            parentId: 'root',
            size: 1024,
            modifiedTime: 1,
            mimeType: 'image/jpeg'
          },
          revision: '1'
        }
      }
    ],
    totalSize: 1024,
    itemCount: 1,
    createdAt: 1,
    updatedAt: 1,
    mechanism: PlanMechanism.Bytes,
    placement: Placement.PreservePath,
    source: binding,
    destination: { ...binding, adapter: 'target' }
  } as unknown as ByteTransferPlan
}

async function mount() {
  return await render(
    <MemoryRouter>
      <ReviewDialog open onOpenChange={() => {}} />
    </MemoryRouter>
  )
}

afterEach(() => {
  store.reason = null
})

const start = () =>
  page
    .getByRole('button', { name: 'Continue saved import' })
    .element() as HTMLButtonElement

it('says which session to restore, and will not start without it', async () => {
  const { rerender } = await mount()
  // Same screen, same plan, one variable: the answer the context gives.
  expect(start().disabled).toBe(false)
  await expect.element(page.getByText(/Connect your/)).not.toBeInTheDocument()

  store.reason = START_REFUSALS.destination
  await rerender(
    <MemoryRouter>
      <ReviewDialog open onOpenChange={() => {}} />
    </MemoryRouter>
  )
  await expect.element(page.getByText(store.reason)).toBeVisible()
  expect(start().disabled).toBe(true)
})

it('says the device cannot hold a block, and will not start either', async () => {
  // The probe's answer reached the screen through the same one sentence: no
  // clause of the dialog's own, and nothing to press that would try anyway.
  store.reason = START_REFUSALS.device
  await mount()
  await expect.element(page.getByText(START_REFUSALS.device)).toBeVisible()
  expect(start().disabled).toBe(true)
})
