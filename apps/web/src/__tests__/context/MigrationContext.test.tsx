import { useState } from 'react'
import { act } from '@/__tests__/test-utils/act'
import { afterEach, beforeEach, expect, expectTypeOf, it, vi } from 'vitest'
import { createTransferStorage, writeStoredCheckpoint } from '@sozos/persist'
import type * as persist from '@sozos/persist'
import {
  ExecutionStatus,
  ItemState,
  PlanMechanism,
  Placement,
  SelectionKind,
  type ByteSize,
  type TransferCheckpoint,
  OUTCOME,
  NOT_COMMITTED
} from '@sozos/contracts'
import type { Storage } from 'unstorage'
import { Button } from '@/components/ui/button'
import { installTestLocks } from '@/__tests__/test-utils/locks'
import { MigrationProvider, useMigration } from '@/context/MigrationProvider'
import type { MigrationContextValue } from '@/context/MigrationProvider'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'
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
// Compaction takes the same per-job lock a write does, so the double has to be
// in place for a saved import to leave the browser at all.
let restoreLocks: (() => void) | undefined
beforeEach(() => {
  restoreLocks = installTestLocks()
})
afterEach(async () => {
  restoreLocks?.()
  restoreLocks = undefined
  await (await createTransferStorage('test')).clear()
})
/**
 * Persist a fixture in the stored layout.
 *
 * The writer takes the plan, the status and the item indexes that changed, so
 * a fixture must say `dirty`. Otherwise only the header moves and the read-back
 * is composed from a plan the fixture never wrote.
 */
async function writeFixture(storage: Storage, record: TransferCheckpoint) {
  await writeStoredCheckpoint(storage, {
    plan: record.plan,
    status: record.status,
    savedAt: record.savedAt,
    writePlan: true,
    dirty: record.plan.items.map((_, index) => index)
  })
}
function checkpoint(
  status: ExecutionStatus = ExecutionStatus.Completed
): TransferCheckpoint {
  return {
    version: 0,
    jobId: 'finished',
    status,
    savedAt: 1,
    lastCompletedIndex: -1,
    plan: {
      id: 'finished',
      items: [],
      totalSize: 0,
      itemCount: 0,
      createdAt: 1,
      updatedAt: 1,
      mechanism: PlanMechanism.Bytes,
      placement: Placement.PreservePath,
      source: {
        adapter: 'synthetic',
        deployment: 'https://fixture.invalid',
        principal: 'account',
        namespace: 'drive',
        root: 'root'
      },
      destination: {
        adapter: 'sia-storage',
        deployment: 'https://fixture.invalid',
        principal: 'account',
        namespace: 'drive',
        root: 'root'
      }
    },
    progress: {
      pendingCount: 0,
      unknownCount: 0,
      completedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      bytesTransferred: 0,
      totalBytes: 0,
      transferRate: 0
    }
  }
}
function Probe() {
  const context = useMigration()
  const [error, setError] = useState('')
  return (
    <>
      <p>
        {context.hasIncompleteMigration
          ? 'Checkpoint available'
          : 'No checkpoint'}
      </p>
      <p>Import drive: {context.incompleteMigrationAdapter ?? 'none'}</p>
      <p>
        {context.sourceProvider || context.destinationWriter
          ? 'Connected'
          : 'Disconnected'}
      </p>
      <p role="alert">{context.checkpointError || error}</p>
      <p>
        {context.hasSavedImports ? 'Saved imports found' : 'No saved imports'}
      </p>
      <p>{context.isResuming ? 'Reviewing saved import' : 'Not reviewing'}</p>
      <p>Selected import: {context.migrationPlan?.id ?? 'none'}</p>
      <Button
        variant="plain"
        size="sm"
        onClick={() => context.refreshSavedImports()}
      >
        Refresh saved imports
      </Button>
      <Button
        variant="plain"
        size="sm"
        onClick={() => {
          void context.beginResume().catch((reason) => setError(reason.message))
        }}
      >
        Select resume
      </Button>
      <Button
        variant="plain"
        size="sm"
        onClick={() => {
          void context
            .beginResume('older')
            .catch((reason) => setError(reason.message))
        }}
      >
        Select older
      </Button>
      <Button
        variant="plain"
        size="sm"
        onClick={() => {
          void context.leaveResume().catch((reason) => setError(reason.message))
        }}
      >
        Back to start
      </Button>
    </>
  )
}
async function mount() {
  await act(async () => {
    await render(
      <MigrationProvider>
        <Probe />
      </MigrationProvider>
    )
  })
}
it('removes a finished all-skipped review and leaves nothing behind', async () => {
  const storage = await createTransferStorage('test')
  const saved = checkpoint(ExecutionStatus.Paused)
  saved.plan.items = [
    {
      id: 'item-1',
      state: ItemState.Skipped,
      retryCount: 0,
      outcome: {
        kind: OUTCOME.knownNotCommitted,
        reason: NOT_COMMITTED.collisionSkipped
      },
      selection: {
        kind: SelectionKind.File,
        file: {
          id: 'file-1',
          name: 'clip.mp4',
          path: '/clip.mp4',
          parentId: 'root',
          size: 10 as ByteSize,
          modifiedTime: 1,
          mimeType: 'video/mp4'
        }
      }
    }
  ]
  saved.plan.itemCount = 1
  saved.plan.totalSize = 10
  saved.progress.skippedCount = 1
  saved.progress.totalBytes = 10
  await writeFixture(storage, saved)
  await storage.setItem('review-finished:finished', {
    version: 1,
    jobId: 'finished'
  })
  await mount()
  await expect.element(page.getByText('No checkpoint')).toBeVisible()
  await expect.element(page.getByText('No saved imports')).toBeVisible()
  // Nothing was copied, so there is nothing to remember either.
  expect(await storage.getKeys()).toEqual([])
})

it('compacts a completed checkpoint instead of offering it as an interrupted migration', async () => {
  const storage = await createTransferStorage('test')
  await writeFixture(storage, checkpoint())
  await mount()
  await expect.element(page.getByText('No checkpoint')).toBeVisible()
  await expect.element(page.getByText('No saved imports')).toBeVisible()
  expect(await storage.getKeys()).toEqual([])
})
it('reports corrupt checkpoints without discarding them or hiding another valid checkpoint', async () => {
  const storage = await createTransferStorage('test')
  await storage.setItem('transfer:broken', { state: ExecutionStatus.Running })
  await writeFixture(storage, checkpoint(ExecutionStatus.Paused))
  await mount()
  await expect.element(page.getByText('Checkpoint available')).toBeVisible()
  // The drive the saved import was started against is known from the checkpoint,
  // which is read before any plan is published.
  await expect.element(page.getByText('Import drive: synthetic')).toBeVisible()
  await expect.element(page.getByText('Saved imports found')).toBeVisible()
  expect(page.getByRole('alert').element().textContent).toContain(
    'Saved data was not changed'
  )
  expect(await storage.getItem('transfer:broken')).toEqual({
    state: ExecutionStatus.Running
  })
})
it('shows no saved entry for an empty browser and updates after the last record is removed', async () => {
  const storage = await createTransferStorage('test')
  await mount()
  await expect.element(page.getByText('No saved imports')).toBeVisible()
  await writeFixture(storage, checkpoint(ExecutionStatus.Paused))
  await act(async () => {
    await page.getByText('Refresh saved imports').click()
  })
  await expect.element(page.getByText('Saved imports found')).toBeVisible()
  await storage.removeItem('transfer:finished')
  await act(async () => {
    await page.getByText('Refresh saved imports').click()
  })
  await expect.element(page.getByText('No saved imports')).toBeVisible()
})

it('leaves resume without deleting or hiding the saved import', async () => {
  const storage = await createTransferStorage('test')
  await writeFixture(storage, checkpoint(ExecutionStatus.Paused))
  await mount()
  await act(async () => {
    await page.getByText('Select resume').click()
  })
  await expect.element(page.getByText('Reviewing saved import')).toBeVisible()
  await act(async () => {
    await page.getByText('Back to start').click()
  })
  await expect.element(page.getByText('Not reviewing')).toBeVisible()
  await expect.element(page.getByText('Checkpoint available')).toBeVisible()
  expect(await storage.hasItem('transfer:finished')).toBe(true)
})

it('opens an explicitly chosen older saved import instead of only the newest one', async () => {
  const storage = await createTransferStorage('test')
  const older = checkpoint(ExecutionStatus.Paused)
  older.jobId = 'older'
  older.plan.id = 'older'
  await writeFixture(storage, older)
  const newer = checkpoint(ExecutionStatus.Paused)
  newer.savedAt = 10
  await writeFixture(storage, newer)
  await mount()
  await act(async () => {
    await page.getByText('Select older').click()
  })
  await expect.element(page.getByText('Selected import: older')).toBeVisible()
})

it('drops the warning once a later pass reads everything', async () => {
  const storage = await createTransferStorage('test')
  await storage.setItem('transfer:broken', { state: ExecutionStatus.Running })
  await mount()
  await expect
    .poll(() => page.getByRole('alert').element().textContent)
    .toContain('could not be read')
  // The record goes, and the next pass finds nothing to warn about.
  await storage.removeItem('transfer:broken')
  await act(async () => {
    await page.getByText('Refresh saved imports').click()
  })
  await expect
    .poll(() => page.getByRole('alert').element().textContent)
    .toBe('')
})

it('does not reconnect accounts from an unversioned checkpoint', async () => {
  const storage = await createTransferStorage('test')
  await storage.setItem('transfer:finished', {
    ...checkpoint(ExecutionStatus.Paused),
    version: undefined
  })
  await mount()
  await expect.element(page.getByText('No checkpoint')).toBeVisible()
  expect(page.getByRole('alert').element().textContent).toContain(
    'could not be read'
  )
  await expect.element(page.getByText('Disconnected')).toBeVisible()
  expect(await storage.getItem('transfer:finished')).toBeTruthy()
})

/**
 * A copy's report belongs to the copy's readers. Keeping `progress` out of the
 * connections' value is what makes that true: a reader cannot subscribe to a
 * field the value does not have.
 */
it('starts a copy without a confirmation nobody asks for', () => {
  // The start reads the same answer the button does, so a second flag a caller
  // could set and nothing could read would describe a gate this build does not
  // have.
  expectTypeOf<
    Parameters<MigrationContextValue['startMigration']>
  >().toEqualTypeOf<[]>()
})

it('keeps a copy report out of what the connections are described by', async () => {
  expectTypeOf<MigrationContextValue>().not.toHaveProperty('progress')
  expectTypeOf<MigrationContextValue>().not.toHaveProperty('setProgress')
})
