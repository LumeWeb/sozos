import { afterEach, expect, it, vi } from 'vitest'
import { createStorage, type Storage } from 'unstorage'
import memoryDriver from 'unstorage/drivers/memory'
import {
  ItemState as State,
  type FileReader,
  type FileWriter,
  type FileResource,
  type ReferenceCopyClient,
  type TransferCheckpoint,
  PlanMechanism,
  Placement,
  SelectionKind,
  ItemState,
  ExecutionStatus,
  OUTCOME
} from '@sozos/contracts'
import { TransferCoordinator } from '..'
import {
  corruptHeader,
  corruptPlan,
  jobRecords,
  recordKey
} from './test-records'
import { createTestLease } from './test-lease'
import {
  removeStoredCheckpoint,
  readStoredCheckpoint,
  parseTransferCheckpoint
} from '@sozos/persist'

const stores: Storage[] = []
afterEach(async () => {
  await Promise.all(stores.splice(0).map((s) => s.dispose()))
})
function fixture() {
  const storage = createStorage({ driver: memoryDriver() })
  stores.push(storage)
  const lease = createTestLease()
  const jobs = new TransferCoordinator(storage, lease)
  const source = {
    adapter: 'sia-storage',
    deployment: 'https://same.invalid',
    principal: 'account',
    namespace: 'app-source',
    root: 'selected',
    applicationId: 'app-source',
    credentialPublicId: 'source-key'
  }
  const destination = {
    ...source,
    namespace: 'app-destination',
    root: 'objects',
    applicationId: 'app-destination',
    credentialPublicId: 'destination-key'
  }
  const file: FileResource = {
    id: 'file',
    name: 'a',
    path: '/Folder/a',
    parentId: 'folder',
    size: 3 as FileResource['size'],
    modifiedTime: 1,
    mimeType: 'application/octet-stream',
    checksums: [{ algorithm: 'md5', encoding: 'hex', value: 'RAW' }]
  }
  const reader: FileReader = {
    describe: vi.fn(async (root) => ({ ...source, root })),
    getMetadata: vi.fn(async () => structuredClone(file)),
    readFile: vi.fn(async () => new Blob([Uint8Array.of(1, 2, 3)]).stream())
  }
  const writer: FileWriter = {
    describe: vi.fn(async () => destination),
    writeFile: vi.fn(async (path, stream) => {
      expect([
        ...new Uint8Array(await new Response(stream).arrayBuffer())
      ]).toEqual([1, 2, 3])
      return { success: true, path, objectId: 'stored' }
    })
  }
  const client: ReferenceCopyClient = {
    describe: vi.fn(async () => ({
      source: { ...source, root: 'objects' },
      destination
    })),
    inspect: vi.fn(async (objectId) => ({
      objectId,
      size: 7,
      metadata: [0, 255]
    })),
    copy: vi.fn<ReferenceCopyClient['copy']>(async (_bindings, object) => ({
      success: true,
      objectId: object.objectId
    }))
  }
  return {
    storage,
    lease,
    jobs,
    source,
    destination,
    file,
    reader,
    writer,
    client
  }
}

it('uses a Sia app as a byte source without any cloud category or target application identity method', async () => {
  const f = fixture()
  const plan = await f.jobs.prepareBytes(
    f.reader,
    f.writer,
    [f.file],
    'selected'
  )
  expect(plan).toMatchObject({
    mechanism: PlanMechanism.Bytes,
    placement: Placement.PreservePath,
    source: { namespace: 'app-source' },
    destination: { namespace: 'app-destination' },
    itemCount: 1
  })
  expect(plan.items[0]!.selection).toEqual({
    kind: SelectionKind.File,
    file: f.file
  })
  expect('name' in f.reader).toBe(false)
  expect('getAppMeta' in f.writer).toBe(false)
  expect(vi.mocked(f.reader.readFile)).not.toHaveBeenCalled()
  const write = vi.mocked(f.writer.writeFile).getMockImplementation()!
  vi.mocked(f.writer.writeFile).mockImplementation(async (...args) => {
    const cp = (await readStoredCheckpoint(f.storage, plan.id))!
    expect(cp.plan.items[0]).toMatchObject({
      state: ItemState.InProgress,
      attemptId: expect.any(String)
    })
    expect(await f.storage.getItem(`foreign:${plan.id}`)).toBeNull()
    return write(...args)
  })
  await f.jobs.executeBytes(plan, f.reader, f.writer)
  expect(f.jobs.getSnapshot()).toMatchObject({
    status: ExecutionStatus.Completed,
    progress: { bytesTransferred: 3 },
    plan: { mechanism: PlanMechanism.Bytes }
  })
  expect(Object.isFrozen(f.jobs.getSnapshot()!.plan)).toBe(true)
  expect((await readStoredCheckpoint(f.storage, plan.id))!.version).toBe(0)
})

it('rejects a stored and reviewed single-backslash selection before payload admission', async () => {
  const f = fixture()
  const plan = await f.jobs.prepareBytes(
    f.reader,
    f.writer,
    [f.file],
    'selected'
  )
  f.file.name = 'a\\b'
  f.file.path = '/Folder/' + f.file.name
  Object.assign(plan.items[0]!.selection.file, f.file)
  await corruptPlan(f.storage, plan.id, (stored) => {
    Object.assign(stored.items[0]!.selection.file, f.file)
  })
  await expect(f.jobs.executeBytes(plan, f.reader, f.writer)).rejects.toThrow()
  expect(f.reader.readFile).not.toHaveBeenCalled()
  expect(f.writer.writeFile).not.toHaveBeenCalled()
})

it('never manufactures file observations in public reference plans, snapshots, results or v3 records', async () => {
  const f = fixture()
  const plan = await f.jobs.prepareReference(f.client, [
    { objectId: 'native', policy: { conflict: 'allow-native-upsert' } }
  ])
  expect(plan.items[0]!.selection).toEqual({
    kind: SelectionKind.Object,
    object: { objectId: 'native', size: 7, metadata: [0, 255] },
    policy: { conflict: 'allow-native-upsert', metadata: { kind: 'preserve' } }
  })
  const results = await f.jobs.executeReference(plan, f.client)
  const raw = await readStoredCheckpoint(f.storage, plan.id)
  for (const view of [plan, results, f.jobs.getSnapshot(), raw]) {
    const json = JSON.stringify(view)
    for (const forbidden of [
      'sourceFile',
      'sourceProvider',
      'destinationWriter',
      'mimeType',
      'parentId',
      'modifiedTime',
      'path'
    ])
      expect(json).not.toContain('"' + forbidden + '"')
  }
  expect(f.jobs.getSnapshot()!.progress.bytesTransferred).toBe(0)
  expect(vi.mocked(f.reader.readFile)).not.toHaveBeenCalled()
})

it('preserves IDs, attempts, acknowledgements and unknown effects across restart without replay', async () => {
  const f = fixture()
  vi.mocked(f.client.copy).mockResolvedValue({
    success: false,
    effect: 'unknown',
    observedObjectId: 'native',
    acknowledgedObjectIds: ['seen'],
    error: 'lost reply'
  })
  const plan = await f.jobs.prepareReference(f.client, [
    { objectId: 'native', policy: { conflict: 'allow-native-upsert' } }
  ])
  await f.jobs.executeReference(plan, f.client)
  const before = (await readStoredCheckpoint(f.storage, plan.id))!
  expect(before.plan.items[0]).toMatchObject({
    id: plan.items[0]!.id,
    attemptId: expect.any(String),
    objectId: 'native',
    acknowledgedObjectIds: ['seen'],
    outcome: { kind: OUTCOME.unknown }
  })
  const restarted = new TransferCoordinator(f.storage, f.lease)
  await restarted.executeReference(before.plan, f.client)
  expect(f.client.copy).toHaveBeenCalledTimes(1)
  expect(restarted.getSnapshot()!.status).toBe('needs-reconciliation')
  expect(
    (await readStoredCheckpoint(f.storage, plan.id))!.plan.items[0]
  ).toEqual(before.plan.items[0])
})

it.each([1, 2, 4])(
  'refuses header version %s in the canonical namespace without changing it or reading payload',
  async (version) => {
    const f = fixture()
    const plan = await f.jobs.prepareBytes(
      f.reader,
      f.writer,
      [f.file],
      'selected'
    )
    await corruptHeader(f.storage, plan.id, { version })
    const before = await jobRecords(f.storage, plan.id)
    await expect(f.jobs.executeBytes(plan, f.reader, f.writer)).rejects.toThrow(
      /saved import/
    )
    expect(await jobRecords(f.storage, plan.id)).toEqual(before)
    expect(f.reader.readFile).not.toHaveBeenCalled()
  }
)

it.each(['principal', 'resource', 'policy', 'id'] as const)(
  'rejects altered reviewed reference %s under lease before native copy',
  async (field) => {
    const f = fixture()
    const plan = await f.jobs.prepareReference(f.client, [
      { objectId: 'native', policy: { conflict: 'allow-native-upsert' } }
    ])
    const reviewed = structuredClone(plan)
    if (field === 'principal') reviewed.source.principal = 'other'
    if (field === 'resource') reviewed.items[0]!.selection.object.metadata = [9]
    if (field === 'policy')
      reviewed.items[0]!.selection.policy.metadata = {
        kind: 'replace',
        bytes: [9]
      }
    if (field === 'id') reviewed.items[0]!.id = 'different'
    await expect(f.jobs.executeReference(reviewed, f.client)).rejects.toThrow(
      /changed since review/
    )
    expect(f.client.copy).not.toHaveBeenCalled()
  }
)

it('rejects fake fields, mismatched mechanisms and contradictory checkpoint counts rather than normalizing them', async () => {
  const f = fixture()
  const plan = await f.jobs.prepareReference(f.client, [
    { objectId: 'native', policy: { conflict: 'allow-native-upsert' } }
  ])
  const cp = (await readStoredCheckpoint(f.storage, plan.id))!
  for (const edit of [
    (c: TransferCheckpoint) =>
      Object.assign(c.plan.items[0]!, { sourceFile: f.file }),
    (c: TransferCheckpoint) => {
      c.progress.completedCount = 9
    },
    (c: TransferCheckpoint) =>
      Object.assign(c.plan, { placement: Placement.PreservePath })
  ]) {
    const malformed = structuredClone(cp)
    edit(malformed)
    expect(() => parseTransferCheckpoint(malformed, plan.id)).toThrow()
  }
  const bytes = await f.jobs.prepareBytes(
    f.reader,
    f.writer,
    [f.file],
    'selected'
  )
  await expect(f.jobs.executeReference(bytes, f.client)).rejects.toThrow(
    /reference mechanism/
  )
  await expect(f.jobs.executeBytes(plan, f.reader, f.writer)).rejects.toThrow(
    /byte mechanism/
  )
})

it('does not load unrelated keys when a transfer record is missing', async () => {
  const f = fixture()
  const plan = await f.jobs.prepareBytes(
    f.reader,
    f.writer,
    [f.file],
    'selected'
  )
  const cp = await readStoredCheckpoint(f.storage, plan.id)
  await removeStoredCheckpoint(f.storage, plan.id)
  await f.storage.setItem(`foreign:${plan.id}`, cp)
  await expect(f.jobs.executeBytes(plan, f.reader, f.writer)).rejects.toThrow(
    /No saved import was found/
  )
  expect(await f.storage.getItem(`foreign:${plan.id}`)).toEqual(cp)
  expect(f.writer.writeFile).not.toHaveBeenCalled()
})

it.each([false, true])(
  'preserves review context through overlapping and reentrant jobs; subscriber=%s',
  async (subscriber) => {
    const f = fixture()
    const a = await f.jobs.prepareBytes(
      f.reader,
      f.writer,
      [f.file],
      'selected'
    )
    const b = await f.jobs.prepareBytes(
      f.reader,
      f.writer,
      [f.file],
      'selected'
    )
    let entered!: () => void
    let release!: () => void
    const writing = new Promise<void>((resolve) => {
      entered = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const original = vi.mocked(f.writer.writeFile).getMockImplementation()!
    vi.mocked(f.writer.writeFile).mockImplementation(async (...args) => {
      entered()
      await gate
      return original(...args)
    })
    let reentrant: Promise<unknown> | undefined
    const unsubscribe = f.jobs.subscribe(() => {
      if (subscriber && !reentrant)
        reentrant = f.jobs
          .executeBytes(b, f.reader, f.writer)
          .catch((e: Error) => e.message)
    })
    const first = f.jobs.executeBytes(a, f.reader, f.writer)
    await writing
    try {
      await expect(f.jobs.executeBytes(a, f.reader, f.writer)).rejects.toThrow(
        'already in progress'
      )
      if (subscriber) expect(await reentrant).toContain('already in progress')
      else
        await expect(
          f.jobs.executeBytes(b, f.reader, f.writer)
        ).rejects.toThrow('already in progress')
    } finally {
      release()
      await first
      unsubscribe()
    }
    vi.mocked(f.writer.writeFile).mockImplementation(original)
    await f.jobs.executeBytes(b, f.reader, f.writer)
    expect(f.writer.writeFile).toHaveBeenCalledTimes(2)
    expect((await readStoredCheckpoint(f.storage, a.id))!.status).toBe(
      'completed'
    )
    expect((await readStoredCheckpoint(f.storage, b.id))!.status).toBe(
      'completed'
    )
  }
)

it.each(['saved', 'reviewed'] as const)(
  'rejects changed canonical updatedAt in %s authority before effects',
  async (side) => {
    const f = fixture()
    const plan = await f.jobs.prepareBytes(
      f.reader,
      f.writer,
      [f.file],
      'selected'
    )
    if (side === 'saved') {
      await corruptPlan(f.storage, plan.id, (stored) => {
        stored.updatedAt++
      })
    } else plan.updatedAt++
    await expect(f.jobs.executeBytes(plan, f.reader, f.writer)).rejects.toThrow(
      /changed since review/
    )
    expect(f.reader.readFile).not.toHaveBeenCalled()
    expect(f.writer.writeFile).not.toHaveBeenCalled()
  }
)

it.each(['terminal', 'currentFile', 'eta'] as const)(
  'rejects contradictory stored %s without changing the record',
  async (field) => {
    const f = fixture()
    const plan = await f.jobs.prepareBytes(
      f.reader,
      f.writer,
      [f.file],
      'selected'
    )
    if (field === 'terminal')
      // Pending items cannot be complete; the stored status is checked, not trusted.
      await corruptHeader(f.storage, plan.id, {
        status: ExecutionStatus.Completed
      })
    else
      // Progress is derived, so a stored progress field would be residue: the
      // header rejects unknown keys outright.
      await corruptHeader(
        f.storage,
        plan.id,
        field === 'eta'
          ? { eta: 'invalid' }
          : { currentFile: { sourceFile: { path: '/manufactured' } } }
      )
    const before = await jobRecords(f.storage, plan.id)
    await expect(readStoredCheckpoint(f.storage, plan.id)).rejects.toThrow()
    await expect(
      f.jobs.executeBytes(plan, f.reader, f.writer)
    ).rejects.toThrow()
    expect(await jobRecords(f.storage, plan.id)).toEqual(before)
    expect(f.reader.readFile).not.toHaveBeenCalled()
  }
)
it('does not find executable work outside the transfer namespace', async () => {
  const f = fixture()
  const plan = await f.jobs.prepareBytes(
    f.reader,
    f.writer,
    [f.file],
    'selected'
  )
  const saved = await jobRecords(f.storage, plan.id)
  await f.storage.setItem(`foreign:${plan.id}`, saved)
  await f.storage.removeItem(`transfer:${plan.id}`)
  expect(await readStoredCheckpoint(f.storage, plan.id)).toBeNull()
  await expect(f.jobs.executeBytes(plan, f.reader, f.writer)).rejects.toThrow(
    'No saved import was found'
  )
  expect(await f.storage.getItem(`foreign:${plan.id}`)).toEqual(saved)
  expect(f.reader.readFile).not.toHaveBeenCalled()
})

it('admits no payload when saving the initial attempting state fails', async () => {
  const f = fixture()
  const plan = await f.jobs.prepareBytes(
    f.reader,
    f.writer,
    [f.file],
    'selected'
  )
  const before = await readStoredCheckpoint(f.storage, plan.id)
  const set = f.storage.setItem.bind(f.storage)
  vi.spyOn(f.storage, 'setItem').mockImplementation(async (key, value) => {
    if (
      key === recordKey(plan.id) &&
      (value as { state?: string }).state === State.InProgress
    )
      throw new Error('attempt save failed')
    return set(key, value)
  })
  await expect(f.jobs.executeBytes(plan, f.reader, f.writer)).rejects.toThrow(
    'attempt save failed'
  )
  expect(f.reader.readFile).not.toHaveBeenCalled()
  expect(f.writer.writeFile).not.toHaveBeenCalled()
  const saved = (await readStoredCheckpoint(f.storage, plan.id))!
  expect(saved.plan).toEqual(before!.plan)
  expect(saved.plan.items[0]!.attemptId).toBeUndefined()
  expect(saved.plan.items[0]!.state).toBe(State.Pending)
})

it('does not replay completed effects after final status persistence fails', async () => {
  const f = fixture()
  const plan = await f.jobs.prepareBytes(
    f.reader,
    f.writer,
    [f.file],
    'selected'
  )
  const set = f.storage.setItem.bind(f.storage)
  vi.spyOn(f.storage, 'setItem').mockImplementation(async (key, value) => {
    if (
      key === `transfer:${plan.id}` &&
      (value as { status?: string }).status === ExecutionStatus.Completed
    )
      throw new Error('final save failed')
    return set(key, value)
  })
  await expect(f.jobs.executeBytes(plan, f.reader, f.writer)).rejects.toThrow(
    'Final status persistence failed'
  )
  const saved = (await readStoredCheckpoint(f.storage, plan.id))!
  expect(saved.plan.items[0]!.outcome?.kind).toBe('committed')
  const next = new TransferCoordinator(f.storage, f.lease)
  await expect(
    next.executeBytes(saved.plan, f.reader, f.writer)
  ).rejects.toThrow('completed')
  expect(f.writer.writeFile).toHaveBeenCalledTimes(1)
  expect(f.jobs.getSnapshot()).toMatchObject({
    durable: false,
    status: ExecutionStatus.Interrupted
  })
})

it('keeps durable attempting evidence when outcome persistence fails and admits no later item', async () => {
  const f = fixture()
  const second = { ...f.file, id: 'second', name: 'b', path: '/Folder/b' }
  const plan = await f.jobs.prepareBytes(
    f.reader,
    f.writer,
    [f.file, second],
    'selected'
  )
  const set = f.storage.setItem.bind(f.storage)
  vi.spyOn(f.storage, 'setItem').mockImplementation(async (key, value) => {
    if (
      key === recordKey(plan.id) &&
      (value as { state?: string }).state === State.Completed
    )
      throw new Error('save failed')
    return set(key, value)
  })
  await expect(f.jobs.executeBytes(plan, f.reader, f.writer)).rejects.toThrow(
    /Couldn’t save the upload result/
  )
  const durable = (await readStoredCheckpoint(f.storage, plan.id))!
  expect(durable.plan.items[0]).toMatchObject({
    state: ItemState.InProgress,
    attemptId: expect.any(String)
  })
  expect(f.writer.writeFile).toHaveBeenCalledTimes(1)
  expect(f.jobs.getSnapshot()).toMatchObject({
    durable: false,
    status: ExecutionStatus.NeedsReconciliation
  })
})
