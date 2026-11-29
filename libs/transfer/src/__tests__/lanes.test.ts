/**
 * How many destination commits are open at once.
 *
 * Every upload is expected to hold two slabs of shard buffers before it reads a
 * byte, so the lane is one on every device the budget knows about. These tests
 * count overlapping commits, so a change to concurrency has to show that it still
 * holds the buffers it claims.
 */
import { expect, it } from 'vitest'
import { delay } from '@sozos/contracts'
import { createStorage } from 'unstorage'
import memoryDriver from 'unstorage/drivers/memory'
import { TransferCoordinator } from '..'
import { createTestLease } from './test-lease'
import type {
  FileReader,
  FileResource,
  FileWriter,
  GroupedWrite
} from '@sozos/contracts'

const binding = {
  adapter: 'source',
  deployment: 'https://example.invalid',
  principal: 'account',
  namespace: 'drive',
  root: 'root'
}

function copies(count: number): FileResource[] {
  return Array.from({ length: count }, (_, index): FileResource => ({
    id: String(index),
    name: `a${index}.jpg`,
    path: `/Plants/a${index}.jpg`,
    size: 10 as FileResource['size'],
    modifiedTime: 1,
    mimeType: 'image/jpeg',
    parentId: 'root'
  }))
}

async function fixture(options: {
  count: number
  concurrency: number
  grouping: boolean
  rails?: number
  /** Bin budget; small values make several bins out of a few files. */
  binBytes?: number
}) {
  const storage = createStorage({ driver: memoryDriver() })
  const engine = new TransferCoordinator(storage, createTestLease(), {
    concurrency: options.concurrency,
    ...(options.rails === undefined ? {} : { rails: options.rails }),
    ...(options.grouping
      ? { grouping: { maxBytes: options.binBytes ?? 1_000, maxItems: 256 } }
      : {})
  })
  const selected = copies(options.count)
  // Overlap is measured per destination call, whichever kind it is.
  let open = 0
  let peak = 0
  const enter = () => {
    open += 1
    peak = Math.max(peak, open)
  }
  const leave = () => {
    open -= 1
  }
  const source = {
    describe: async () => binding,
    getMetadata: async (id: string) => selected.find((file) => file.id === id)!,
    readFile: async () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(10))
          controller.close()
        }
      })
  } as unknown as FileReader
  const target = {
    describe: async () => binding,
    async writeFile(path: string) {
      enter()
      try {
        await delay()
        return { success: true as const, path, objectId: `solo:${path}` }
      } finally {
        leave()
      }
    },
    async writeGroup(writes: readonly GroupedWrite[]) {
      enter()
      try {
        await delay()
        return writes.map((write) => ({
          id: write.id,
          result: {
            success: true as const,
            path: write.path,
            objectId: `group:${write.path}`
          }
        }))
      } finally {
        leave()
      }
    }
  } as unknown as FileWriter
  const plan = await engine.prepareBytes(source, target, selected)
  return { engine, source, target, plan, peak: () => peak }
}

it('keeps one grouped commit open at a time, however many files wait', async () => {
  const f = await fixture({ count: 12, concurrency: 1, grouping: true })
  const results = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(results.every((result) => result.success)).toBe(true)
  expect(f.peak()).toBe(1)
})

it('keeps one ungrouped commit open at a time on the derived lane', async () => {
  const f = await fixture({ count: 6, concurrency: 1, grouping: false })
  const results = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(results.every((result) => result.success)).toBe(true)
  expect(f.peak()).toBe(1)
})

it('opens as many commits as the caller asked for, so the counter sees overlap', async () => {
  // This states what the counter measures, apart from the app's derivation.
  const f = await fixture({ count: 6, concurrency: 3, grouping: false })
  await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(f.peak()).toBe(3)
})

it('runs bins on the rails the device allows, instead of one at a time', async () => {
  // Two rails, bins of 1,000 bytes, files of 10 bytes: plenty of bins to overlap.
  const f = await fixture({
    count: 12,
    concurrency: 1,
    grouping: true,
    rails: 2,
    binBytes: 50
  })
  const results = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(results.every((result) => result.success)).toBe(true)
  // Two commits in the air at once: the rail count is a ceiling.
  expect(f.peak()).toBe(2)
})

it('keeps one rail when the caller asks for one, even with work queued', async () => {
  const f = await fixture({
    count: 12,
    concurrency: 1,
    grouping: true,
    rails: 1,
    binBytes: 50
  })
  await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(f.peak()).toBe(1)
})
