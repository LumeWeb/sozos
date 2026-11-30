/**
 * What a second import reads about the first one.
 *
 * A finished import is compacted into one durable answer, and the next scan reads
 * that answer rather than the path a file happened to land at. The difference
 * shows up in three places: nothing is left to do, an unchanged file is named as
 * unchanged, and a file that changed under the same path is not offered as new
 * work — it is reported as a different file at an occupied path.
 */
import { createTransferStorage } from '@sozos/persist'
import { TransferCoordinator, browserJobLease } from '@sozos/transfer'
import { expect, it } from 'vitest'
import type { ByteSize } from '@sozos/contracts'
import { scanIncremental } from '@/lib/incremental'
import { compactFinishedImports } from '@/lib/saved-imports'

it('reads the confirmed copy from the first run, not the path it landed at', async () => {
  const storage = await createTransferStorage('browser')
  const runBinding = {
    adapter: 'synthetic-source',
    deployment: 'https://example.invalid',
    principal: 'alice',
    namespace: 'home',
    root: 'root'
  }
  const destination = { ...runBinding, adapter: 'synthetic-destination' }
  let revision = 'rev1'
  let existing: { path: string; id: string; size: number }[] = []
  const current = () => ({
    id: 'doc',
    name: 'doc',
    path: '/doc',
    parentId: 'root',
    size: 3 as ByteSize,
    modifiedTime: 1,
    mimeType: 'text/plain',
    revision
  })
  const source = {
    describe: async () => runBinding,
    getMetadata: async (id: string) =>
      id === 'doc' ? current() : Promise.reject(new Error('no such file')),
    readFile: async () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Uint8Array.of(1, 2, 3))
          controller.close()
        }
      }),
    listFolder: async function* () {
      yield current()
    }
  }
  const writer = {
    describe: async () => destination,
    inspectExisting: async (paths: readonly string[]) =>
      existing.filter((entry) => paths.includes(entry.path)),
    writeFile: async (path: string) => {
      existing = [{ path, id: 'remote', size: 3 }]
      return { success: true, path }
    }
  }
  try {
    const coordinator = new TransferCoordinator(storage, browserJobLease)
    const plan = await coordinator.prepareBytes(
      source as never,
      writer as never,
      [current() as never]
    )
    await coordinator.executeBytes(plan, source as never, writer as never)
    expect(coordinator.getSnapshot()?.status).toBe('completed')

    // Compaction is what turns a finished import into the one durable answer a
    // later run can read.
    const remaining = await compactFinishedImports(storage)
    expect(remaining).toEqual([])

    const keys = await storage.getKeys()
    expect(keys.filter((key) => key.startsWith('transfer:')).length).toBe(0)
    expect(
      keys.filter((key) => key.startsWith('confirmed:')).length
    ).toBeGreaterThan(0)

    // Same document, same revision: known unchanged, and nothing to import.
    const unchanged = await scanIncremental(
      source as never,
      writer as never,
      storage
    )
    expect(unchanged.observed[0]?.history).toBe('unchanged-source')
    expect(unchanged.toImport).toHaveLength(0)

    // New revision at the same path: the path is still occupied, so it is not new
    // work — but the file is not the copy that was made, and it says so.
    revision = 'rev2'
    const changed = await scanIncremental(
      source as never,
      writer as never,
      storage
    )
    expect(changed.observed[0]?.history).toBe('changed-source')
    expect(changed.toImport).toHaveLength(0)
  } finally {
    await storage.dispose()
  }
})
