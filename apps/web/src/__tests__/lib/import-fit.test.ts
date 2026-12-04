import { expect, it } from 'vitest'
import type { ByteSize, FileResource, TransferItem } from '@sozos/contracts'
import { SIA_OPTIMAL_DATA_BYTES } from '@sozos/sia-storage'
import { importFit } from '@/lib/import-fit'

const slab = SIA_OPTIMAL_DATA_BYTES

const file = (id: string, size: number): FileResource => ({
  id,
  parentId: 'root',
  name: id,
  path: `/${id}`,
  size: size as ByteSize,
  modifiedTime: 1,
  mimeType: 'image/jpeg',
  revision: id
})

const item = (
  id: string,
  size: number,
  conflict?:
    | { action: 'overwrite-current'; observedId: string }
    | { action: 'replace-if-current'; observedId: string }
    | { action: 'add-version'; observedIds: string[] }
): TransferItem =>
  ({
    id,
    state: 'pending',
    retryCount: 0,
    selection: {
      kind: 'file',
      file: file(id, size),
      ...(conflict ? { conflict } : {})
    }
  }) as TransferItem

const account = (freeBytes: number) => ({
  limitBytes: freeBytes * 4,
  pinnedBytes: freeBytes * 3,
  freeBytes
})

const observed = (id: string, size: number) => ({
  path: `/${id}`,
  id: `object:${id}`,
  size,
  updatedAt: 1,
  isCurrent: true
})

it('needs the blocks it uploads, without crediting what nothing frees', () => {
  const fit = importFit({
    items: [item('a', 10), item('b', 10)],
    observed: [],
    account: account(slab * 4)
  })
  // Two small files share one block, and the block is what the account is charged.
  expect(fit.neededBytes).toBe(slab)
  expect(fit.freedBytes).toBe(0)
  expect(fit.fits).toBe(true)
  expect(fit.shortBytes).toBe(0)
})

it('counts a replacement’s old copy as space that comes back', () => {
  // The run writes replacements first, so each delete lands before the adds that
  // need the room it frees.
  const fit = importFit({
    items: [
      item('kept', 10, {
        action: 'overwrite-current',
        observedId: 'object:kept'
      }),
      item('added', 10)
    ],
    observed: [observed('kept', slab * 2)],
    account: account(slab)
  })
  expect(fit.freedBytes).toBe(slab * 2)
  // One block for the replacement, and the add fits inside what it frees.
  expect(fit.neededBytes).toBe(slab)
  expect(fit.fits).toBe(true)
})

it('states how much more than the free space the run needs', () => {
  const fit = importFit({
    items: [item('a', slab * 2)],
    observed: [],
    account: account(slab)
  })
  expect(fit.neededBytes).toBe(slab * 2)
  expect(fit.fits).toBe(false)
  expect(fit.shortBytes).toBe(slab)
})

it('never credits a version add with freeing anything', () => {
  // A version sits beside what was there; only the two replacement actions delete.
  const fit = importFit({
    items: [item('v', slab, { action: 'add-version', observedIds: ['old'] })],
    observed: [observed('v', slab * 3)],
    account: account(slab)
  })
  expect(fit.freedBytes).toBe(0)
  expect(fit.fits).toBe(true)
})

it('leaves a replacement that the inventory no longer shows without credit', () => {
  const fit = importFit({
    items: [
      item('gone', slab, { action: 'replace-if-current', observedId: 'x' })
    ],
    observed: [],
    account: account(slab)
  })
  expect(fit.freedBytes).toBe(0)
  expect(fit.fits).toBe(true)
})
