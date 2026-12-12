import { expect, it } from 'vitest'

import { createTransferStorage } from '@sozos/persist'
import { previewStorage } from '@/lib/thumbnail-jobs'
import { ownedPreviews, readPreviewIndex } from '@/lib/saved-imports/previews'

import { checkpoint, writeFixture } from './fixtures'

it('claims a preview journal written under any of the shapes an older build used', async () => {
  const storage = await createTransferStorage('test')
  try {
    const record = checkpoint('list')
    const item = record.plan.items[0]!
    const sibling = checkpoint('sibling')
    sibling.plan.source.root = 'preview:other'
    await writeFixture(previewStorage(storage), sibling)
    // The stored id and the root it names are separate: a build names the root by the
    // record it belongs to, while the key carries whatever id that build generated.
    const roots = [
      `preview:${record.plan.id}`,
      `preview:${record.plan.id}:${item.id}`,
      `preview:${record.plan.id}:${item.id}:64`,
      `preview:${record.plan.id}:${item.id}:512`
    ]
    for (const [index, root] of roots.entries()) {
      const id = `journal-${index}`
      const journal = checkpoint(id)
      journal.plan.source.root = root
      await writeFixture(previewStorage(storage), journal)
      const previews = await readPreviewIndex(storage, await storage.getKeys())
      // A build that wrote one preview per import, per item, or per item and size left
      // evidence this record still owns, so a removal and a compaction reach it.
      expect(
        ownedPreviews(previews, record).map((stored) => stored.id)
      ).toContain(id)
      // Ownership is not containment: another plan's journal is not this record's, so
      // a removal that acted on it would delete evidence for a different import.
      expect(
        ownedPreviews(previews, record).map((stored) => stored.id)
      ).not.toContain('sibling')
      // Every journal written here reads, so an unreadable record cannot be hiding
      // behind this pass.
      expect(previews.unreadableReason).toBeNull()
    }
  } finally {
    await storage.dispose()
  }
})

it('reads only the keys that name a preview', async () => {
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('transfer'))
    await writeFixture(previewStorage(storage), checkpoint('preview'))

    const index = await readPreviewIndex(storage, await storage.getKeys())

    expect(index.records.map((record) => record.id)).toEqual(['preview'])
    expect(index.unreadableReason).toBeNull()
  } finally {
    await storage.dispose()
  }
})

it('names a preview record it cannot read, and still reads the ones after it', async () => {
  const storage = await createTransferStorage('test')
  try {
    const previews = previewStorage(storage)
    await writeFixture(previews, checkpoint('broken'))
    await writeFixture(previews, checkpoint('readable'))
    // A header that is not a saved import is a record this browser holds and cannot
    // describe, so a row says why rather than showing no preview evidence at all.
    await previews.setItem('transfer:broken', 'not a saved import')

    const index = await readPreviewIndex(storage, await storage.getKeys())

    // One unreadable record does not stop the pass: the previews that follow it are
    // still indexed, so listing and removal see every record they can read.
    expect(index.records.map((record) => record.id)).toEqual(['readable'])
    expect(index.unreadableReason).toBe(
      'Invalid saved import: this record was written by a different version. Your saved data was not changed.'
    )
  } finally {
    await storage.dispose()
  }
})
