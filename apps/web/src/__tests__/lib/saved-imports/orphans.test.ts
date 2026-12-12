import { expect, it } from 'vitest'
import { createTransferStorage, previewKey } from '@sozos/persist'
import { browserJobLease } from '@sozos/transfer'
import { installTestLocks } from '@/__tests__/test-utils/locks'
import { collectOrphanPreviews } from '@/lib/saved-imports/orphans'
import { previewStorage } from '@/lib/thumbnail-jobs'
import { checkpoint, previewOf, writeFixture } from './fixtures'

it('collects a journal whose record is gone and keeps one whose record is here', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    await writeFixture(storage, checkpoint('here'))
    const kept = previewOf('here', checkpoint('here'))
    const orphan = previewOf('gone', checkpoint('gone'))
    await writeFixture(previewStorage(storage), kept)
    await writeFixture(previewStorage(storage), orphan)

    const collected = await collectOrphanPreviews(
      storage,
      await storage.getKeys()
    )

    expect(collected).toEqual(['gone'])
    expect(await storage.hasItem(previewKey(kept.plan.id))).toBe(true)
    expect(await storage.hasItem(previewKey(orphan.plan.id))).toBe(false)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('keeps a journal whose record has not been written yet because a run holds it', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    // A run writes its preview journals before the record a listing can see, so the
    // absence of a record is not the absence of an owner while the job is held.
    const running = previewOf('job_a', checkpoint('job_a'))
    await writeFixture(previewStorage(storage), running)
    await browserJobLease.withExclusive('job_a', async () => {
      const collected = await collectOrphanPreviews(
        storage,
        await storage.getKeys()
      )
      expect(collected).toEqual([])
    })
    expect(await storage.hasItem(previewKey(running.plan.id))).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('does not collect the journal of a record whose id begins with the absent one', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    // `job_1x` is a record of its own: a key compared without the segment boundary
    // would let a missing `job_1` sweep away evidence that is still in use.
    await writeFixture(storage, checkpoint('job_1x'))
    const neighbour = previewOf('job_1x', checkpoint('job_1x'))
    await writeFixture(previewStorage(storage), neighbour)

    const collected = await collectOrphanPreviews(
      storage,
      await storage.getKeys()
    )

    expect(collected).toEqual([])
    expect(await storage.hasItem(previewKey(neighbour.plan.id))).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('leaves a journal that names no record at all', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    // Nothing can say whose this is, so nothing removes it: the sweep's targets are
    // attributable by construction, and an unattributable key is not a target.
    await storage.setItem('preview:transfer:unparsed', { corrupt: true })

    const collected = await collectOrphanPreviews(
      storage,
      await storage.getKeys()
    )

    expect(collected).toEqual([])
    expect(await storage.hasItem('preview:transfer:unparsed')).toBe(true)
  } finally {
    restore()
    await storage.dispose()
  }
})

it('lists the store once for a sweep of many journals', async () => {
  const restore = installTestLocks()
  const storage = await createTransferStorage('test')
  try {
    for (const id of ['gone-a', 'gone-b', 'gone-c'])
      await writeFixture(previewStorage(storage), previewOf(id, checkpoint(id)))
    const keys = await storage.getKeys()
    let listings = 0
    const counted = new Proxy(storage, {
      get(target, prop, receiver) {
        if (prop !== 'getKeys') return Reflect.get(target, prop, receiver)
        return async (...args: Parameters<typeof target.getKeys>) => {
          listings += 1
          return target.getKeys(...args)
        }
      }
    })
    expect(await collectOrphanPreviews(counted, keys)).toHaveLength(3)
    // The keys a removal needs come from the sweep's own listing, not from one per
    // journal, and the removal reaches the journals' file lists and item records.
    expect(listings).toBe(0)
    expect(
      (await storage.getKeys()).filter((key) => key.startsWith('preview:'))
    ).toEqual([])
  } finally {
    restore()
    await storage.dispose()
  }
})
