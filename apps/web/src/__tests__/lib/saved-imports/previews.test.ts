import { expect, it } from 'vitest'

import { createTransferStorage } from '@sozos/persist'
import { previewStorage } from '@/lib/thumbnail-jobs'
import { previewRoots, readPreviewIndex } from '@/lib/saved-imports/previews'

import { checkpoint, writeFixture } from './fixtures'

it('names every root a record may have written its previews under', () => {
  const record = checkpoint('list')
  const item = record.plan.items[0]!
  const roots = previewRoots(record)

  // A preview is stored per import, per item, and per item and size, so an older build
  // that wrote one of those shapes still left evidence this record owns.
  expect([...roots].every((root) => root.startsWith('preview:'))).toBe(true)
  expect(roots.size).toBe(1 + record.plan.items.length * 3)
  expect(roots).toContain(`preview:${record.plan.id}`)
  expect(roots).toContain(`preview:${record.plan.id}:${item.id}:64`)
  expect(roots).toContain(`preview:${record.plan.id}:${item.id}:512`)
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
