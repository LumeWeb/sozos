// One file end to end: what is reported while the bytes leave, and which outcome
// stays out of the confirmed count.
import { OUTCOME } from '@sozos/contracts'
import { readStoredCheckpoint } from '@sozos/persist'
import { fixture } from './test-fixture'
import type { FileResource } from '@sozos/contracts'
import { expect, it, vi } from 'vitest'

it('reports streamed source bytes before acknowledgement without saving them as confirmed progress', async () => {
  const f = await fixture()
  const file = {
    ...f.plan.items[0]!.selection.file,
    size: 10 as FileResource['size']
  }
  vi.mocked(f.source.getMetadata).mockResolvedValue(file)
  const plan = await f.engine.prepareBytes(f.source, f.target, [file])
  vi.mocked(f.source.readFile).mockResolvedValue(
    new ReadableStream<Uint8Array>(
      {
        start(controller) {
          controller.enqueue(new Uint8Array(4))
          controller.enqueue(new Uint8Array(6))
          controller.close()
        }
      },
      { highWaterMark: 0 }
    )
  )
  let releaseWrite!: () => void
  let confirmWrite!: () => void
  let reachedFirst!: () => void
  let reachedEof!: () => void
  const first = new Promise<void>((resolve) => {
    reachedFirst = resolve
  })
  const eof = new Promise<void>((resolve) => {
    reachedEof = resolve
  })
  const release = new Promise<void>((resolve) => {
    releaseWrite = resolve
  })
  const confirm = new Promise<void>((resolve) => {
    confirmWrite = resolve
  })
  vi.mocked(f.target.writeFile).mockImplementation(async (path, data) => {
    const reader = data.getReader()
    expect((await reader.read()).value?.byteLength).toBe(4)
    reachedFirst()
    await release
    expect((await reader.read()).value?.byteLength).toBe(6)
    expect((await reader.read()).done).toBe(true)
    reachedEof()
    await confirm
    return { success: true, path, objectId: 'ack' }
  })
  const work = f.engine.executeBytes(plan, f.source, f.target)
  try {
    await first
    const itemId = plan.items[0]!.id
    expect(f.engine.getSnapshot()?.progress).toMatchObject({
      reading: { [itemId]: 4 },
      bytesTransferred: 0,
      completedCount: 0
    })
    const saved = await readStoredCheckpoint(f.storage, plan.id)
    expect(saved?.progress.bytesTransferred).toBe(0)
    expect(saved?.progress).not.toHaveProperty('reading')
    releaseWrite()
    await eof
    expect(f.engine.getSnapshot()?.progress).toMatchObject({
      reading: { [itemId]: 10 },
      bytesTransferred: 0,
      completedCount: 0
    })
  } finally {
    releaseWrite()
    confirmWrite()
  }
  await work
  expect(f.engine.getSnapshot()?.progress).toMatchObject({
    bytesTransferred: 10,
    completedCount: 1
  })
  expect(f.engine.getSnapshot()?.progress).not.toHaveProperty('reading')
})

it('does not convert fully read source bytes into a confirmed write after an uncertain destination response', async () => {
  const f = await fixture()
  const file = {
    ...f.plan.items[0]!.selection.file,
    size: 4 as FileResource['size']
  }
  vi.mocked(f.source.getMetadata).mockResolvedValue(file)
  const plan = await f.engine.prepareBytes(f.source, f.target, [file])
  vi.mocked(f.source.readFile).mockResolvedValue(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(4))
        controller.close()
      }
    })
  )
  vi.mocked(f.target.writeFile).mockImplementation(async (path, data) => {
    const reader = data.getReader()
    expect((await reader.read()).value?.byteLength).toBe(4)
    expect((await reader.read()).done).toBe(true)
    return {
      success: false,
      path,
      error: 'No acknowledgement',
      effect: 'unknown'
    }
  })
  const results = await f.engine.executeBytes(plan, f.source, f.target)
  expect(results[0]?.item.outcome).toEqual({ kind: OUTCOME.unknown })
  expect(f.engine.getSnapshot()?.progress).toMatchObject({
    bytesTransferred: 0,
    completedCount: 0
  })
  expect(f.engine.getSnapshot()?.progress).not.toHaveProperty('reading')
  const saved = await readStoredCheckpoint(f.storage, plan.id)
  expect(saved?.progress).not.toHaveProperty('reading')
  expect(f.target.writeFile).toHaveBeenCalledTimes(1)
})
