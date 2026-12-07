import { vi } from 'vitest'
import { createStorage } from 'unstorage'
import memoryDriver from 'unstorage/drivers/memory'
import { TransferCoordinator } from '../index'
import type { Meter } from '@sozos/contracts'
import type { FileReader, FileResource, FileWriter } from '@sozos/contracts'

export function controlledLease() {
  const held = new Set<string>()
  const loss = new AbortController()
  return {
    loss,
    async withExclusive<T>(
      id: string,
      body: (guard: { lost: AbortSignal; assertHeld(): void }) => Promise<T>
    ) {
      if (held.has(id))
        throw new Error('This migration is already running in another tab')
      held.add(id)
      try {
        return await body({
          lost: loss.signal,
          assertHeld() {
            if (!held.has(id) || loss.signal.aborted)
              throw new Error('Lease lost')
          }
        })
      } finally {
        held.delete(id)
      }
    }
  }
}
export async function fixture(count = 1, meter?: () => Meter | undefined) {
  const storage = createStorage({ driver: memoryDriver() })
  const lease = controlledLease()
  const engine = new TransferCoordinator(storage, lease, {
    ...(meter ? { meter } : {})
  })
  const files = Array.from({ length: count }, (_, i): FileResource => ({
    id: String(i),
    name: `a${i}`,
    path: `/a${i}`,
    size: 0 as FileResource['size'],
    modifiedTime: 1,
    mimeType: 'text/plain',
    parentId: 'root'
  }))
  const binding = {
    adapter: 'source',
    deployment: 'https://example.invalid',
    principal: 'account',
    namespace: 'drive',
    root: 'root'
  }
  const source = {
    name: 'source',
    describe: vi.fn(async () => binding),
    getMetadata: vi.fn(async (id: string) => files.find((f) => f.id === id)!),
    readFile: vi.fn(
      async () =>
        new ReadableStream<Uint8Array>({
          start(c) {
            c.close()
          }
        })
    )
  } as unknown as FileReader
  const target = {
    describe: vi.fn(async () => binding),
    getAppMeta: () => ({ name: 'target' }),
    writeFile: vi.fn(async (path: string) => ({
      success: true,
      path,
      objectId: 'ack'
    }))
  } as unknown as FileWriter
  const plan = await engine.prepareBytes(source, target, files)
  return { storage, lease, engine, source, target, plan }
}
