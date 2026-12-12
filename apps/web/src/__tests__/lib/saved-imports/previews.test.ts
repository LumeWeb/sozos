import { expect, it } from 'vitest'

import { createTransferStorage, isPreviewKey, previewId } from '@sozos/persist'
import { previewStorage } from '@/lib/thumbnail-jobs'
import { previewRoots, readPreviewIndex } from '@/lib/saved-imports/previews'

import { checkpoint, writeFixture } from './fixtures'

/** The root a stored preview journal names, read back from the key the store holds. */
const rootOf = async (
  storage: Awaited<ReturnType<typeof createTransferStorage>>,
  id: string
) => {
  const keys = (await storage.getKeys()).filter(isPreviewKey)
  const key = keys.find((candidate) => previewId(candidate) === id)!
  return `preview:${previewId(key)}`
}

it('names the root a preview journal was written under for every older shape', async () => {
  const storage = await createTransferStorage('test')
  try {
    const record = checkpoint('list')
    const item = record.plan.items[0]!
    for (const id of [
      record.plan.id,
      `${record.plan.id}:${item.id}`,
      `${record.plan.id}:${item.id}:64`,
      `${record.plan.id}:${item.id}:512`
    ]) {
      await writeFixture(previewStorage(storage), checkpoint(id))
      // A build that wrote one preview per import, per item, or per item and size left
      // a journal this record still owns, so its root has to be one of the named ones.
      expect(previewRoots(record)).toContain(await rootOf(storage, id))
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
