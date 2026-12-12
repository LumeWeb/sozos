import { ItemState, SelectionKind } from '@sozos/contracts'
import { expect, it } from 'vitest'
import type {
  ByteSize,
  FileResource,
  ObservedDestinationFile,
  TransferItem
} from '@sozos/contracts'
import { SIA_OPTIMAL_DATA_BYTES } from '@sozos/sia-storage'
import { importFit, sameImportFit } from '@/lib/import-fit'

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
    state: ItemState.Pending,
    retryCount: 0,
    selection: {
      kind: SelectionKind.File,
      file: file(id, size),
      ...(conflict ? { conflict } : {})
    }
  }) as TransferItem

const account = (freeBytes: number) => ({
  limitBytes: freeBytes * 4,
  pinnedBytes: freeBytes * 3,
  freeBytes
})

const observed = (id: string, size: number): ObservedDestinationFile => ({
  path: `/${id}`,
  id: `object:${id}`,
  size,
  updatedAt: 1,
  isCurrent: true
})

// The screens pass the destination's declaration, as they do for the bins.
const groupedReplacements = true

it('needs the blocks it uploads, without crediting what nothing frees', () => {
  const fit = importFit({
    items: [item('a', 10), item('b', 10)],
    observed: [],
    account: account(slab * 4),
    groupedReplacements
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
    account: account(slab),
    groupedReplacements
  })
  expect(fit.freedBytes).toBe(slab * 2)
  // The replacement shares its block with the add beside it: one block between them.
  expect(fit.neededBytes).toBe(slab)
  expect(fit.fits).toBe(true)
})

it('states how much more than the free space the run needs', () => {
  const fit = importFit({
    items: [item('a', slab * 2)],
    observed: [],
    account: account(slab),
    groupedReplacements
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
    account: account(slab),
    groupedReplacements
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
    account: account(slab),
    groupedReplacements
  })
  expect(fit.freedBytes).toBe(0)
  expect(fit.fits).toBe(true)
})

it('charges a version add its own block beside the files that share one', () => {
  // A version is not a copy the destination can pack with its neighbours, so it
  // commits alone and pays for a block of its own.
  const fit = importFit({
    items: [
      item('a', 10),
      item('b', 10),
      item('v', 10, { action: 'add-version', observedIds: ['old'] })
    ],
    observed: [observed('v', slab * 3)],
    account: account(slab * 4),
    groupedReplacements
  })
  expect(fit.neededBytes).toBe(slab * 2)
  expect(fit.freedBytes).toBe(0)
})

it('credits only whole blocks a deleted copy held on its own', () => {
  // The account charges whole blocks, and a block is unpinned only when nothing is
  // left in it. A copy that shared its block gives back nothing, so the credit is
  // the whole blocks the deleted copy filled by itself.
  const fit = importFit({
    items: [
      item('kept', slab, {
        action: 'replace-if-current',
        observedId: 'object:kept'
      }),
      item('added', slab)
    ],
    observed: [observed('kept', 10)],
    account: account(slab * 2),
    groupedReplacements
  })
  expect(fit.freedBytes).toBe(0)
  // The replacement is its own commit, so the two copies need a block each.
  expect(fit.neededBytes).toBe(slab * 2)
})

it('leaves a replacement its own commit where the destination cannot split it', () => {
  // Without grouped replacements an overwrite is one commit, so it may not share
  // the block its neighbour fills.
  const items = [
    item('a', 10),
    item('kept', 10, {
      action: 'overwrite-current',
      observedId: 'object:kept'
    })
  ]
  const shared = importFit({
    items,
    observed: [],
    account: account(slab),
    groupedReplacements: true
  })
  const alone = importFit({
    items,
    observed: [],
    account: account(slab),
    groupedReplacements: false
  })
  expect(shared.neededBytes).toBe(slab)
  expect(alone.neededBytes).toBe(slab * 2)
})

it('tells a measurement apart from the same measurement recomputed', () => {
  const fit = importFit({
    items: [item('a', 10)],
    observed: [],
    account: account(slab),
    groupedReplacements
  })
  // A plan arrives as a new object for the same decisions, so the screen compares
  // what it measured rather than the object it measured from: publishing by
  // identity would set state on every render.
  expect(sameImportFit(fit, { ...fit })).toBe(true)
  expect(sameImportFit(fit, null)).toBe(false)
  expect(sameImportFit(null, null)).toBe(true)
  expect(sameImportFit(fit, { ...fit, shortBytes: fit.shortBytes + 1 })).toBe(
    false
  )
})

it('charges the copies in flight at once, not every replacement in the wave', () => {
  // The pool keeps one commit per rail in flight, so the wave's peak is the
  // heaviest window of that many commits. Summing all of them refuses a re-import
  // that would run on space it frees.
  const replacements = ['a', 'b', 'c'].map((id) =>
    item(id, slab, { action: 'replace-if-current', observedId: `object:${id}` })
  )
  const fit = importFit({
    items: [...replacements, item('added', slab)],
    observed: ['a', 'b', 'c'].map((id) => observed(id, slab)),
    account: account(slab * 2),
    groupedReplacements,
    rails: 2
  })
  // Two replacements and the add sit in flight together, and the three deletes give
  // back three blocks: the highest point is two blocks.
  expect(fit.freedBytes).toBe(slab * 3)
  expect(fit.neededBytes).toBe(slab * 2)
  expect(fit.fits).toBe(true)
})
