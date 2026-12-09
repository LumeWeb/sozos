import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import {
  ItemState,
  PlanMechanism,
  Placement,
  OUTCOME,
  NOT_COMMITTED
} from '@sozos/contracts'
import type {
  ByteTransferPlan,
  FileResource,
  ItemOutcome
} from '@sozos/contracts'
import { ReviewDialog } from '@/components/steps/review/ReviewDialog'

/**
 * Finishing a review hides the reminder to resume it, so the press is asked
 * about first, in a dialog that names which of the two situations this is.
 *
 * Everything below the screen (the plans, the conflicts, the destination check)
 * is stubbed, so the claim here is the button and the question.
 * `useReviewRun` is left real, so the confirmed press runs through to the
 * context's `finishReview`.
 */

const store = vi.hoisted(() => ({
  finishReview: vi.fn(async () => {}),
  choicesBusy: false,
  items: [] as { state: ItemState; outcome?: ItemOutcome }[]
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
    finishReview: store.finishReview,
    // This file is about finishing; the start side is answered by its own test.
    setImportSpace: vi.fn(),
    startAnswer: { ok: true }
  })
}))

import type * as reviewChoices from '@/components/steps/review/review-choices'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'

vi.mock('@/components/steps/review/review-choices', async (importOriginal) => ({
  ...(await importOriginal<typeof reviewChoices>()),
  // The real hook reads its lists off the plan, so this one does too: a fixture
  // that disagreed with its own plan describes a state the screen cannot
  // reach.
  useReviewChoices: () => ({
    unresolved: [],
    skipped: store.items.flatMap((item, index) =>
      item.state === ItemState.Skipped ? [`/file-${index}.jpg`] : []
    ),
    replaced: [],
    versioned: [],
    stale: [],
    capabilities: { replace: true, version: true },
    busy: store.choicesBusy,
    result: null,
    decisionFor: () => 'skip',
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
    items: store.items.map((item, index) => ({
      id: `item-${index}`,
      state: item.state,
      retryCount: 0,
      selection: {
        file: {
          id: `file-${index}`,
          name: `file-${index}.jpg`,
          path: `/file-${index}.jpg`,
          parentId: 'root',
          size: 1024,
          modifiedTime: 1,
          mimeType: 'image/jpeg'
        } as FileResource,
        revision: '1'
      },
      outcome:
        item.outcome ??
        (item.state === ItemState.Skipped
          ? {
              kind: OUTCOME.knownNotCommitted,
              reason: NOT_COMMITTED.collisionSkipped
            }
          : undefined)
    })),
    totalSize: 0,
    itemCount: store.items.length,
    createdAt: 1,
    updatedAt: 1,
    mechanism: PlanMechanism.Bytes,
    placement: Placement.PreservePath,
    source: binding,
    destination: { ...binding, adapter: 'target' }
  } as unknown as ByteTransferPlan
}

afterEach(() => {
  store.finishReview.mockClear()
  store.choicesBusy = false
  store.items = []
})

async function mount() {
  await render(
    <MemoryRouter>
      <ReviewDialog open onOpenChange={() => {}} />
    </MemoryRouter>
  )
}

it('asks before it marks an import finished, because finishing hides the reminder', async () => {
  store.items = [{ state: ItemState.Completed }, { state: ItemState.Skipped }]
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Finish review' }))
  const dialog = await page.getByRole('dialog', {
    name: 'Mark this import finished?'
  })
  expect(store.finishReview).not.toHaveBeenCalled()
  await userEvent.click(
    dialog.getByRole('button', { name: 'Finish and hide reminder' })
  )
  await vi.waitFor(() => expect(store.finishReview).toHaveBeenCalledOnce())
})

it('leaves the reminder where it was when the finish question is declined', async () => {
  store.items = [{ state: ItemState.Completed }]
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Finish review' }))
  const dialog = await page.getByRole('dialog', {
    name: 'Mark this import finished?'
  })
  await userEvent.click(dialog.getByRole('button', { name: 'Not now' }))
  expect(store.finishReview).not.toHaveBeenCalled()
  await expect
    .element(page.getByRole('dialog', { name: 'Mark this import finished?' }))
    .not.toBeInTheDocument()
})

it('says nothing was copied when every file was skipped', async () => {
  store.items = [{ state: ItemState.Skipped }, { state: ItemState.Skipped }]
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Finish review' }))
  const dialog = await page.getByRole('dialog', {
    name: 'Finish without copying files?'
  })
  // The count is derived from the plan and the plural from the count; a screen
  // that said "1 files" would be reporting a state it is not in.
  expect(dialog.element().textContent).toContain(
    'You skipped 2 files, so nothing will be copied.'
  )
})

it('offers the finish press when every file left is one nobody could confirm', async () => {
  // The start is disabled for want of a runnable file, so finishing is the only
  // press that closes this review: without it the resume reminder stays for good.
  store.items = [
    {
      state: ItemState.Failed,
      outcome: { kind: OUTCOME.unknown } as ItemOutcome
    }
  ]
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Finish review' }))
  const dialog = await page.getByRole('dialog', {
    name: 'Finish without the file that needs checking?'
  })
  expect(dialog.element().textContent).toContain(
    '1 file needs checking, and Sozos won’t copy it again on its own.'
  )
})

it('holds the finish press while a choice is still saving', async () => {
  // A finish hides the reminder before the saved plan has settled, so the two
  // exits answer to the same gate.
  store.items = [{ state: ItemState.Completed }]
  store.choicesBusy = true
  await mount()
  await expect
    .element(page.getByRole('button', { name: 'Finish review' }))
    .toBeDisabled()
})

it('offers the finish press for a file a run died on', async () => {
  // The saved plan keeps it in progress, so nothing is runnable and the start is
  // disabled: without this press the reminder has no way out.
  store.items = [{ state: ItemState.InProgress }]
  await mount()
  await expect
    .element(page.getByRole('button', { name: 'Finish review' }))
    .toBeEnabled()
})
