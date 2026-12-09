import { ItemState, SelectionKind } from '@sozos/contracts'
import { expect, expectTypeOf, it } from 'vitest'
import type {
  ByteSize,
  FileResource,
  FileTransferItem,
  TransferItem
} from '@sozos/contracts'
import {
  BIN_BYTES,
  BIN_ITEM_SAFETY,
  BIN_LIMITS,
  binLayout,
  groupsReplacements,
  shareable
} from '@/lib/bins'

const file = (id: string, size: number, path = `/${id}`): FileResource => ({
  id,
  parentId: 'root',
  name: id,
  path,
  size: size as ByteSize,
  modifiedTime: 1,
  mimeType: 'image/jpeg',
  revision: id
})

const item = (
  id: string,
  size: number,
  conflict?:
    | { action: 'add-version' | 'overwrite-current'; observedIds: string[] }
    | { action: 'replace-if-current'; observedId: string }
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

// The screens ask the destination for this and pass the answer in.
const layout = (items: TransferItem[], groupedReplacements = true) =>
  binLayout(items, groupedReplacements)

it('fills a bin by bytes, not by counting files', () => {
  // Small files take as many as fill the slabs they share, with no round number.
  const small = Array.from({ length: 500 }, (_, index) =>
    item(`small-${index}`, 100_000)
  )
  const rows = layout(small)
  expect(rows).toHaveLength(1)
  const bin = 'bin' in rows[0]! ? rows[0].bin : undefined
  expect(bin?.members).toHaveLength(500)
  // 500 × 100 KB is 50 MB: one bin, well inside four slabs.
  expect(bin!.bytes).toBe(50_000_000)
})

it('starts a new bin when the bytes are spent, whatever the file count', () => {
  const rows = layout(
    Array.from({ length: 6 }, (_, index) => item(`big-${index}`, BIN_BYTES))
  )
  // A file the size of a bin cannot share one, so each gets its own commit:
  // six boxes, each holding a single file.
  expect(rows).toHaveLength(6)
  for (const row of rows) {
    const bin = 'bin' in row ? row.bin : undefined
    expect(bin?.members).toHaveLength(1)
    expect(bin?.bytes).toBe(BIN_BYTES)
  }
})

it('a file that fills a bin by itself is still a box', () => {
  // The box is where a group's blocks are drawn, so a lone large file gets the
  // same treatment as the group beside it.
  const rows = layout([item('only', 318_000)])
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ bin: { bytes: 318_000 } })
  expect('bin' in rows[0]! && rows[0].bin.members).toHaveLength(1)
})

it('keeps unshareable items out of bins', () => {
  const version = item('version', 1_000, {
    action: 'add-version',
    observedIds: ['a']
  })
  const rows = layout([item('plain', 1_000), version])
  expect(shareable(version, true)).toBe(false)
  expect(
    rows.some((row) => 'single' in row && row.single.id === 'version')
  ).toBe(true)
})

it('keeps the guard a predicate, which is the only thing filter narrows on', () => {
  // `binLayout` relies on `filter` narrowing through `shareable`, and the compiler
  // holds that use: `bins.set` refuses a `TransferItem[]`. What nothing holds is the
  // origin — a caller could paper over a widened guard with its own annotation — so
  // the assertion belongs here, on the guard itself.
  expectTypeOf(
    [item('one', 1_000)].filter((entry) => shareable(entry, true))
  ).toEqualTypeOf<FileTransferItem[]>()
})

it('keeps a replacement out of a shared block where the delete cannot wait', () => {
  // The replacement is its own commit there, so counting it in a bin would report a
  // block that never carries it.
  const replaced = item('replaced', 1_000, {
    action: 'overwrite-current',
    observedIds: ['a']
  })
  expect(shareable(replaced, false)).toBe(false)
  expect(shareable(replaced, true)).toBe(true)
  const alone = layout([item('plain', 1_000), replaced], false)
  expect(
    alone.some((row) => 'single' in row && row.single.id === 'replaced')
  ).toBe(true)
  // Where the destination can split the upload from the delete, it shares the bin.
  const shared = layout([item('plain', 1_000), replaced], true)
  expect(shared).toHaveLength(1)
})

it('takes the destination’s answer, not the writer in hand', () => {
  // The status screen draws bins before a session is open again, and a restored run
  // has a plan and no writer: asking the writer would redraw every replaced file as
  // its own commit and take the block field off the screen. The declaration is the
  // same fact the executor reads, and it is there from the first render.
  expect(groupsReplacements()).toBe(true)
  const replaced = item('replaced', 1_000, {
    action: 'overwrite-current',
    observedIds: ['a']
  })
  const rows = binLayout([item('plain', 1_000), replaced], groupsReplacements())
  expect(rows).toHaveLength(1)
})

it('keeps a zero-byte file out of packing, where it would have no size to add', () => {
  expect(shareable(item('empty', 0), true)).toBe(false)
})

it('the safety valve is a ceiling on files, not the packing rule', () => {
  // Bytes fill a bin; this only stops a pathological folder becoming one commit.
  expect(BIN_ITEM_SAFETY).toBeGreaterThan(1_000)
  expect(BIN_LIMITS).toEqual({ maxBytes: BIN_BYTES, maxItems: BIN_ITEM_SAFETY })
  const tiny = Array.from({ length: BIN_ITEM_SAFETY + 5 }, (_, index) =>
    item(`tiny-${index}`, 64)
  )
  const bins = layout(tiny).filter((row) => 'bin' in row)
  expect(bins.length).toBeGreaterThan(0)
})

it('draws the rows that free space before the rows that only add', () => {
  // The run writes its replacements first, as their own wave, so the screen that
  // reports the run has to list them that way: a row that appears to be waiting
  // behind an add it will actually precede is a lie about the order.
  const rows = layout([
    item('add-a', 1_000),
    item('replaced', 1_000, { action: 'replace-if-current', observedId: 'a' }),
    item('add-b', 1_000)
  ])
  // The two adds share the one bin they always would; the replacement's row,
  // which is its own commit, is now drawn ahead of it.
  expect(
    rows.map((row) => ('bin' in row ? row.bin.members[0]!.id : row.single.id))
  ).toEqual(['replaced', 'add-a'])
})

it('leaves a review that only replaces in plan order', () => {
  // Nothing is added, so there is nothing for a delete to pay for.
  const rows = layout([
    item('first', 1_000, { action: 'replace-if-current', observedId: 'a' }),
    item('second', 1_000, { action: 'replace-if-current', observedId: 'b' })
  ])
  expect(
    rows.map((row) => ('bin' in row ? row.bin.members[0]!.id : row.single.id))
  ).toEqual(['first', 'second'])
})
