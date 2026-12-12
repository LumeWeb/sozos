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
    const sibling = checkpoint('other')
    sibling.plan.source.root = 'preview:other'
    await writeFixture(previewStorage(storage), sibling)
    for (const id of [
      record.plan.id,
      `${record.plan.id}:${item.id}`,
      `${record.plan.id}:${item.id}:64`,
      `${record.plan.id}:${item.id}:512`
    ]) {
      const journal = checkpoint(id)
      journal.plan.source.root = `preview:${id}`
      await writeFixture(previewStorage(storage), journal)
      const index = await readPreviewIndex(storage, await storage.getKeys())
      // A build that wrote one preview per import, per item, or per item and size left
      // evidence this record still owns, so a removal and a compaction reach it.
      expect(ownedPreviews(index, record).map((stored) => stored.id)).toContain(
        id
      )
      // Ownership is not containment: another plan's journal is not this record's, so
      // a removal that acted on it would delete evidence for a different import.
      expect(
        ownedPreviews(index, record).map((stored) => stored.id)
      ).not.toContain('other')
      // A journal whose id carries an item or size segment is refused as an entry by
      // the id grammar, so only the import-shaped journal is expected to read.
      if (!id.includes(':')) expect(index.unreadableReason).toBeNull()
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
