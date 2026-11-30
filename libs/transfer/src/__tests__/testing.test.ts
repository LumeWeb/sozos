/**
 * The fixture stores a plan the way review built one. A stored plan is only
 * readable while its path and the name beside it agree, so a caller that renames
 * the file gets the path that names it — not the one the fixture was born with.
 */
import { ExecutionStatus, SelectionKind } from '@sozos/contracts'
import {
  createTransferStorage,
  parseTransferPlan,
  writeStoredCheckpoint
} from '@sozos/persist'
import { expect, it } from 'vitest'
import { bytePlanFixture } from '../testing'

function selectedPath(plan: ReturnType<typeof bytePlanFixture>): string {
  const selection = plan.items[0]?.selection
  if (selection?.kind !== SelectionKind.File)
    throw new Error('Fixture did not select a file')
  return selection.file.path
}

it('names the file at the path its own folder and name make', () => {
  expect(selectedPath(bytePlanFixture())).toBe('/folder-0/file-a.bin')
})

it('gives each plan its own bindings', () => {
  const first = bytePlanFixture()
  first.source.principal = 'another-account'
  first.destination.adapter = 'another-adapter'

  const second = bytePlanFixture()
  // A plan that carried another case's account would be stored, read back and
  // asserted against as if it were the plan this test asked for.
  expect(second.source.principal).toBe('synthetic-account')
  expect(second.destination.adapter).toBe('fixture-destination')
})

it('moves the path when a caller renames the file', () => {
  const plan = bytePlanFixture({ file: { name: 'other.bin' } })
  expect(selectedPath(plan)).toBe('/folder-0/other.bin')
})

it('stores a renamed file, which a path left behind would refuse', async () => {
  const plan = bytePlanFixture({ file: { name: 'other.bin' } })
  expect(() => parseTransferPlan(plan)).not.toThrow()
  const storage = await createTransferStorage('test')
  try {
    await expect(
      writeStoredCheckpoint(storage, {
        status: ExecutionStatus.Running,
        plan,
        writePlan: true
      })
    ).resolves.toBeUndefined()
  } finally {
    await storage.dispose()
  }
})
