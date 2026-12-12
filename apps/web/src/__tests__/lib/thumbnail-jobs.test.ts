import {
  ExecutionStatus,
  ItemState,
  PlanMechanism,
  type TransferPlan
} from '@sozos/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import type { Storage } from 'unstorage'
import { createStorage } from 'unstorage'
import memoryDriver from 'unstorage/drivers/memory'
import type { CloudProvider } from '@sozos/cloud'
import type {
  EndpointBinding,
  FileResource,
  ByteTransferPlan,
  FileTransferItem,
  TransferCheckpoint
} from '@sozos/contracts'
import { createPackedWriter, SiaStorageWriter } from '@sozos/sia-storage'
import { TransferCoordinator, browserJobLease } from '@sozos/transfer'
import { installTestLocks } from '@/__tests__/test-utils/locks'
import {
  previewKey,
  previewRoot,
  readStoredCheckpoint,
  removeStoredCheckpoint,
  writeStoredCheckpoint
} from '@sozos/persist'
import {
  previewStorage,
  runImmediateThumbnails,
  readPreviewStates
} from '@/lib/thumbnail-jobs'

/**
 * Rewrite a whole record after a test mutates it.
 *
 * The writer takes the plan, the status and the item indexes that changed, so a
 * test that edits an item must say `dirty`. Otherwise only the header moves and
 * the read-back is composed from the plan the test meant to replace.
 */
async function rewriteCheckpoint(
  storage: Storage,
  checkpoint: TransferCheckpoint
) {
  await writeStoredCheckpoint(storage, {
    plan: checkpoint.plan,
    status: checkpoint.status,
    savedAt: checkpoint.savedAt,
    writePlan: true,
    dirty: checkpoint.plan.items.map((_, index) => index)
  })
}

const image = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg=='
  ),
  (ch) => ch.charCodeAt(0)
)
const sourceBinding: EndpointBinding = {
  adapter: 'google-drive',
  deployment: 'https://source.invalid',
  principal: 'reader',
  namespace: 'root',
  root: 'root'
}
const destinationBinding: EndpointBinding = {
  adapter: 'sia-storage',
  deployment: 'https://target.invalid',
  principal: 'owner',
  namespace: 'app',
  root: 'objects'
}
const file: FileResource = {
  id: 'photo',
  name: 'photo.png',
  path: '/photo.png',
  parentId: 'root',
  size: image.length as FileResource['size'],
  modifiedTime: 1234,
  mimeType: 'image/png',
  revision: 'r1'
}
afterEach(() => {
  vi.unstubAllGlobals()
})

async function setup() {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 1, height: 1, close: vi.fn() }))
  )
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext() {
        return { drawImage() {} }
      }
      async convertToBlob() {
        return {
          type: 'image/png',
          size: image.length,
          arrayBuffer: async () => Uint8Array.from(image).buffer
        }
      }
    }
  )
  const restoreLocks = installTestLocks()
  const storage = createStorage({ driver: memoryDriver() })
  const engine = new TransferCoordinator(storage, browserJobLease)
  let selected = structuredClone(file)
  let connectedDestination = structuredClone(destinationBinding)
  const streamImage = () =>
    new ReadableStream<Uint8Array>(
      {
        start(controller) {
          controller.enqueue(Uint8Array.from(image))
          controller.close()
        }
      },
      { highWaterMark: 0 }
    )
  const source = {
    name: 'google-drive',
    capabilities: { supportsRangeRequests: false },
    describe: vi.fn(async () => sourceBinding),
    getMetadata: vi.fn(async () => structuredClone(selected)),
    readFile: vi.fn(async () => streamImage())
  } as unknown as CloudProvider
  const published: { metadata: Record<string, unknown>; bytes: Uint8Array }[] =
    []
  let failure = false
  const uploadPacked = vi.fn(() => {
    const added: { bytes: Uint8Array; metadata: Record<string, unknown> }[] = []
    return {
      async add(stream: ReadableStream<Uint8Array>) {
        const bytes = new Uint8Array(await new Response(stream).arrayBuffer())
        added.push({ bytes, metadata: {} })
        return bytes.length
      },
      async finalize() {
        // One object per stream, as the real packer produces.
        return added.map((written) => ({
          id: () => crypto.randomUUID(),
          updateMetadata(value: Uint8Array) {
            written.metadata = JSON.parse(new TextDecoder().decode(value))
          },
          get record() {
            return written
          }
        }))
      }
    }
  })
  const sdk = createPackedWriter({
    uploadPacked,
    async updateObjectMetadata() {},
    async pinObject(object) {
      if (failure && object.record.metadata.thumbSize === 512)
        throw new Error('pin response lost')
      published.push(object.record)
    }
  })
  const target = new SiaStorageWriter()
  await target.initialize(
    Object.assign(sdk, {
      describe: async () => structuredClone(connectedDestination),
      inspectExisting: async () => []
    })
  )
  const plan = await engine.prepareBytes(
    source,
    target,
    [file],
    'root',
    async () => ({
      name: 'photo.png',
      type: 'image/png',
      size: file.size,
      directory: '',
      createdAt: 1234,
      updatedAt: 1234,
      typeBasis: 'signature',
      timeBasis: 'source'
    })
  )
  const results = await engine.executeBytes(plan, source, target)
  if (!results[0]?.success)
    throw new Error(`Original fixture failed: ${JSON.stringify(results[0])}`)
  const committed = await readStoredCheckpoint(storage, plan.id)
  if (!committed || committed.plan.mechanism !== PlanMechanism.Bytes)
    throw new Error('Original was not durable')
  return {
    storage,
    source,
    target,
    committed: committed.plan,
    published,
    uploads: uploadPacked,
    changeSource() {
      selected = { ...selected, revision: 'r2' }
    },
    switchDestination() {
      connectedDestination = {
        ...connectedDestination,
        principal: 'other-owner'
      }
    },
    fail512() {
      failure = true
    },
    async close() {
      await storage.dispose()
      restoreLocks()
    }
  }
}

it('stores a preview journal under the root its previews describe', async () => {
  const f = await setup()
  try {
    await runImmediateThumbnails(f.storage, f.committed, f.source, f.target)
    // A journal that will not read names nothing, so the key it is stored under has to
    // name the import its previews belong to.
    expect(
      await f.storage.hasItem(previewKey(previewRoot(f.committed.id)))
    ).toBe(true)
  } finally {
    await f.close()
  }
})

/** An entry with its write still to run: no outcome, and no receipt it earned. */
function unsettled(item: FileTransferItem): FileTransferItem {
  const {
    outcome: _outcome,
    receipt: _receipt,
    objectId: _objectId,
    acknowledgedObjectIds: _acknowledged,
    attemptId: _attempt,
    error: _error,
    retryable: _retryable,
    ...row
  } = item
  return { ...row, state: ItemState.Pending, retryCount: 0 }
}

it('adopts a preview journal stored under a job id', async () => {
  const f = await setup()
  try {
    await runImmediateThumbnails(f.storage, f.committed, f.source, f.target)
    const previews = previewStorage(f.storage)
    const root = previewRoot(f.committed.id)
    const stored = await readStoredCheckpoint(previews, root)
    if (!stored) throw new Error('preview journal missing')
    const legacyId = 'job_0f1e'
    const bytes = stored.plan as ByteTransferPlan
    const plan: TransferPlan = {
      ...bytes,
      id: legacyId,
      // One entry still to write: a run only inspects a journal with work left, and
      // what an unsettled entry carries is its state, not the receipt it earned.
      items: bytes.items.map((item, index) =>
        index === 0 ? unsettled(item) : item
      )
    }
    await writeStoredCheckpoint(previews, {
      plan,
      status: ExecutionStatus.Running,
      writePlan: true,
      dirty: plan.items.map((_item: unknown, index: number) => index)
    })
    await removeStoredCheckpoint(previews, root)
    const ops: string[] = []
    const watched = new Proxy(f.storage, {
      get(target, prop, receiver) {
        if (prop === 'removeItem')
          return async (key: string) => {
            ops.push(`remove ${key}`)
            return target.removeItem(key)
          }
        if (prop === 'setItem')
          return async (key: string, value: never) => {
            ops.push(`set ${key}`)
            return target.setItem(key, value)
          }
        return Reflect.get(target, prop, receiver)
      }
    })
    await runImmediateThumbnails(watched, f.committed, f.source, f.target)
    // The old record is gone before the new one exists, so an interruption between the
    // two leaves no journal rather than two a reader cannot choose between.
    const removal = ops.indexOf(`remove preview:transfer:${legacyId}`)
    const firstWrite = ops.findIndex((op) =>
      op.startsWith('set preview:transfer')
    )
    expect(removal).toBeGreaterThanOrEqual(0)
    expect(firstWrite).toBeGreaterThan(removal)
    // The key names the record its previews describe, and the job id it carried is gone.
    const adopted = await readStoredCheckpoint(previews, root)
    expect(adopted).toBeTruthy()
    // Moving the journal keeps what it recorded: the entries it holds are the ones the
    // run wrote, not the plan's blank entries.
    expect(adopted?.plan.items.map((row) => row.id)).toEqual(
      bytes.items.map((row) => row.id)
    )
    // A moved journal keeps the records it wrote, not the blank entries of the plan
    // it names.
    expect(adopted?.plan.items.every((row) => row.receipt?.metadataId)).toBe(
      true
    )
    expect(await readStoredCheckpoint(previews, legacyId)).toBeNull()
  } finally {
    await f.close()
  }
})

it('drops a journal under its key that describes another record', async () => {
  const f = await setup()
  try {
    const root = previewRoot(f.committed.id)
    const plan = {
      ...f.committed,
      id: root,
      source: { ...f.committed.source, root: 'preview:another-record' },
      // An entry that names the other record, so the test can tell whose entry survived.
      items: f.committed.items.map((row) => ({ ...row, id: 'foreign-item' }))
    }
    await writeStoredCheckpoint(previewStorage(f.storage), {
      plan,
      status: ExecutionStatus.Completed,
      writePlan: true,
      dirty: plan.items.map((_item: unknown, index: number) => index)
    })
    const states = await runImmediateThumbnails(
      f.storage,
      f.committed,
      f.source,
      f.target
    )
    expect(states[f.committed.items[0]!.id]).toEqual({
      64: 'confirmed',
      512: 'confirmed'
    })
    // The record under its key described someone else, so none of its entries were
    // adopted: the import's own previews are what is stored afterwards.
    const stored = await readStoredCheckpoint(previewStorage(f.storage), root)
    expect(stored?.plan.items.map((row) => row.id)).not.toContain(
      'foreign-item'
    )
  } finally {
    await f.close()
  }
})

it('puts both preview sizes of one original in a single derivative commit', async () => {
  const f = await setup()
  try {
    expect(f.published.map((row) => row.metadata.kind)).toEqual(['file'])
    expect(await readPreviewStates(f.storage, f.committed)).toEqual({
      [f.committed.items[0]!.id]: { 64: 'waiting', 512: 'waiting' }
    })
    const result = await runImmediateThumbnails(
      f.storage,
      f.committed,
      f.source,
      f.target
    )
    expect(result[f.committed.items[0]!.id]).toEqual({
      64: 'confirmed',
      512: 'confirmed'
    })
    const parent = f.committed.items[0]!.receipt!.metadataId
    expect(f.published.map((row) => row.metadata.kind)).toEqual([
      'file',
      'thumb',
      'thumb'
    ])
    // Packing order is by size, so the commit holds 512 before 64; what matters
    // is that both are described against the same original and neither is alone.
    expect(
      f.published
        .slice(1)
        .map((row) => [row.metadata.thumbForId, row.metadata.thumbSize])
        .sort((left, right) => Number(left[1]) - Number(right[1]))
    ).toEqual([
      [parent, 64],
      [parent, 512]
    ])
    // Two previews, one upload: the import itself is the only other commit.
    expect(f.uploads).toHaveBeenCalledTimes(2)
    // And the record is named for the import: a second photo's previews join
    // this same commit.
    const previews = previewStorage(f.storage)
    const [checkpoint] = await Promise.all(
      (await previews.getKeys())
        .filter((key) => key.startsWith('transfer:'))
        .map((key) =>
          readStoredCheckpoint(previews, key.slice('transfer:'.length))
        )
    )
    expect(checkpoint?.plan.source.root).toBe(`preview:${f.committed.id}`)
    expect(checkpoint?.plan.items).toHaveLength(2)
    await runImmediateThumbnails(f.storage, f.committed, f.source, f.target)
    expect(f.published).toHaveLength(3)
  } finally {
    await f.close()
  }
})

it('reads the preview checkpoint index once for a full status refresh', async () => {
  const f = await setup()
  try {
    const getKeys = vi.spyOn(f.storage, 'getKeys')
    await readPreviewStates(f.storage, f.committed)
    expect(getKeys).toHaveBeenCalledTimes(1)
  } finally {
    await f.close()
  }
})

it('makes previews for a committed original in a reviewed-collision checkpoint', async () => {
  const f = await setup()
  try {
    const saved = await readStoredCheckpoint(f.storage, f.committed.id)
    if (!saved || saved.plan.mechanism !== PlanMechanism.Bytes)
      throw new Error('Missing reviewed checkpoint')
    saved.plan.items[0]!.selection.conflict = {
      action: 'add-version',
      observedIds: ['earlier-copy']
    }
    await rewriteCheckpoint(f.storage, saved)
    expect((await readStoredCheckpoint(f.storage, saved.jobId))?.version).toBe(
      0
    )
    const states = await runImmediateThumbnails(
      f.storage,
      saved.plan,
      f.source,
      f.target
    )
    expect(states[saved.plan.items[0]!.id]).toEqual({
      64: 'confirmed',
      512: 'confirmed'
    })
    expect(f.published.map((row) => row.metadata.kind)).toEqual([
      'file',
      'thumb',
      'thumb'
    ])
  } finally {
    await f.close()
  }
})

it('explains when saved import details cannot support previews without copying again', async () => {
  const f = await setup()
  try {
    await f.storage.removeItem(`transfer:${f.committed.id}`)
    await expect(
      runImmediateThumbnails(f.storage, f.committed, f.source, f.target)
    ).rejects.toThrow(
      'Can’t make previews from this saved import. Check your files in the Sia app before trying again.'
    )
    expect(f.published).toHaveLength(1)
  } finally {
    await f.close()
  }
})

it('labels a committed original without a destination metadata receipt as having unavailable previews', async () => {
  const f = await setup()
  try {
    const saved = await readStoredCheckpoint(f.storage, f.committed.id)
    if (!saved || saved.plan.mechanism !== PlanMechanism.Bytes)
      throw new Error('Missing original')
    delete saved.plan.items[0]!.receipt
    await rewriteCheckpoint(f.storage, saved)
    const statuses = await runImmediateThumbnails(
      f.storage,
      saved.plan,
      f.source,
      f.target
    )
    expect(statuses[saved.plan.items[0]!.id]).toEqual({
      64: 'unavailable',
      512: 'unavailable'
    })
    expect(f.published).toHaveLength(1)
  } finally {
    await f.close()
  }
})

it('leaves a lost 512 acknowledgement nonretryable while preserving the original and 64', async () => {
  const f = await setup()
  try {
    f.fail512()
    const first = await runImmediateThumbnails(
      f.storage,
      f.committed,
      f.source,
      f.target
    )
    expect(first[f.committed.items[0]!.id]).toEqual({
      64: 'confirmed',
      512: 'needs-checking'
    })
    expect(f.published.map((row) => row.metadata.kind)).toEqual([
      'file',
      'thumb'
    ])
    const afterReload = await runImmediateThumbnails(
      f.storage,
      structuredClone(f.committed),
      f.source,
      f.target
    )
    expect(afterReload[f.committed.items[0]!.id]).toEqual({
      64: 'confirmed',
      512: 'needs-checking'
    })
    expect(f.published).toHaveLength(2)
  } finally {
    await f.close()
  }
})

it('rejects a changed destination before generating any derivative', async () => {
  const f = await setup()
  try {
    f.switchDestination()
    await expect(
      runImmediateThumbnails(f.storage, f.committed, f.source, f.target)
    ).rejects.toThrow('Destination changed')
    expect(f.published).toHaveLength(1)
  } finally {
    await f.close()
  }
})

it('does not start previews while their original import is held for cleanup in another tab', async () => {
  const f = await setup()
  let release!: () => void
  let acquired!: () => void
  const ready = new Promise<void>((resolve) => {
    acquired = resolve
  })
  const held = browserJobLease.withExclusive(
    f.committed.id,
    async () =>
      new Promise<void>((resolve) => {
        release = resolve
        acquired()
      })
  )
  await ready
  try {
    await expect(
      runImmediateThumbnails(f.storage, f.committed, f.source, f.target)
    ).rejects.toThrow()
    expect(f.published).toHaveLength(1)
  } finally {
    release()
    await held
    await f.close()
  }
})

it('keeps concurrent preview admission from publishing duplicate sizes', async () => {
  const f = await setup()
  try {
    await Promise.allSettled([
      runImmediateThumbnails(f.storage, f.committed, f.source, f.target),
      runImmediateThumbnails(f.storage, f.committed, f.source, f.target)
    ])
    expect(
      f.published
        .map((row) => row.metadata.thumbSize)
        .filter(Boolean)
        .sort((a, b) => Number(a) - Number(b))
    ).toEqual([64, 512])
    expect(await readPreviewStates(f.storage, f.committed)).toEqual({
      [f.committed.items[0]!.id]: { 64: 'confirmed', 512: 'confirmed' }
    })
  } finally {
    await f.close()
  }
})

it('does not generate previews when the source revision changed after the original committed', async () => {
  const f = await setup()
  try {
    f.changeSource()
    const states = await runImmediateThumbnails(
      f.storage,
      f.committed,
      f.source,
      f.target
    )
    expect(states[f.committed.items[0]!.id]).toEqual({
      64: 'unavailable',
      512: 'unavailable'
    })
    expect(f.published).toHaveLength(1)
  } finally {
    await f.close()
  }
})
