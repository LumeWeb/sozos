import {
  PlanMechanism,
  ItemState,
  ExecutionStatus,
  OUTCOME,
  NOT_COMMITTED,
  SelectionKind
} from '@sozos/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorage, type Storage } from 'unstorage'
import memoryDriver from 'unstorage/drivers/memory'
import { readStoredCheckpoint } from '@sozos/persist'
import type { FileResource, EndpointBinding } from '@sozos/contracts'
import type { ReferenceCopyClient } from '@sozos/contracts'
import {
  INSPECTION_READS,
  REFUSAL_RUN,
  TransferCoordinator
} from '../transfer-coordinator'
import type { FileReader, FileWriter } from '@sozos/contracts'
import { createTestLease } from './test-lease'
const stores: Storage[] = []
afterEach(async () => {
  await Promise.all(stores.splice(0).map((s) => s.dispose()))
})
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}
function fixture() {
  const storage = createStorage({ driver: memoryDriver() })
  stores.push(storage)
  const lease = createTestLease()
  const leasing = vi.spyOn(lease, 'withExclusive')
  const jobs = new TransferCoordinator(storage, lease)
  const file: FileResource = {
    id: 'file',
    name: 'file.bin',
    path: '/Folder/file.bin',
    parentId: 'folder',
    size: 3 as FileResource['size'],
    mimeType: 'application/octet-stream',
    modifiedTime: 7,
    revision: 'reviewed-revision',
    checksums: [
      { algorithm: 'provider-specific', value: 'RAW', encoding: 'opaque' }
    ]
  }
  const sourceBinding: EndpointBinding = {
    adapter: 'source',
    deployment: 'https://source.invalid',
    principal: 'reader',
    namespace: 'home',
    root: 'chosen'
  }
  const destinationBinding: EndpointBinding = {
    adapter: 'sink',
    deployment: 'https://sink.invalid',
    principal: 'writer',
    namespace: 'app',
    root: 'objects'
  }
  const application = {
    id: new Uint8Array(32),
    name: 'sink',
    description: 'Controlled sink',
    serviceUrl: 'https://sink.invalid'
  }
  const source = {
    name: 'source',
    describe: vi.fn(async (root: string) => ({ ...sourceBinding, root })),
    getMetadata: vi.fn<FileReader['getMetadata']>(async () =>
      structuredClone(file)
    ),
    readFile: vi.fn<FileReader['readFile']>(async () =>
      new Blob([Uint8Array.of(1, 2, 3)]).stream()
    )
  } satisfies FileReader & { name: string }
  const target = {
    getAppMeta: () => application,
    describe: vi.fn(async () => structuredClone(destinationBinding)),
    writeFile: vi.fn<FileWriter['writeFile']>(async (path, data) => {
      expect([
        ...new Uint8Array(await new Response(data).arrayBuffer())
      ]).toEqual([1, 2, 3])
      return { success: true, path, objectId: 'stored' }
    })
  } satisfies FileWriter & { getAppMeta(): typeof application }
  return {
    storage,
    lease,
    leasing,
    jobs,
    file,
    source,
    target,
    application,
    sourceBinding,
    destinationBinding
  }
}
it('prepares and executes cloud work with only headless capabilities, retaining the durable attempt-before-write boundary', async () => {
  const f = fixture()
  const plan = await f.jobs.prepareBytes(f.source, f.target, [f.file], 'chosen')
  expect(plan).toMatchObject({
    mechanism: PlanMechanism.Bytes,
    source: { adapter: 'source' },
    destination: { adapter: 'sink' },
    itemCount: 1,
    totalSize: 3
  })
  expect(plan.source).toEqual(f.sourceBinding)
  expect(plan.destination).toEqual(f.destinationBinding)
  expect(f.source.describe).toHaveBeenCalledWith('chosen')
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.target.writeFile).not.toHaveBeenCalled()
  expect((await readStoredCheckpoint(f.storage, plan.id))!.status).toBe('ready')
  const write = f.target.writeFile.getMockImplementation()!
  f.target.writeFile.mockImplementation(async (...args) => {
    const cp = (await readStoredCheckpoint(f.storage, plan.id))!
    expect(cp.plan.items[0]).toMatchObject({
      state: ItemState.InProgress,
      attemptId: expect.any(String)
    })
    return write(...args)
  })
  await f.jobs.executeBytes(plan, f.source, f.target)
  expect(f.jobs.getSnapshot()).toMatchObject({
    status: ExecutionStatus.Completed,
    durable: true,
    progress: { completedCount: 1, bytesTransferred: 3 }
  })
  expect(f.leasing.mock.calls.map(([id]) => id)).toEqual([plan.id, plan.id])
  expect(f.source.getMetadata).toHaveBeenCalledExactlyOnceWith(
    'file',
    'Folder',
    'chosen'
  )
  expect(f.target.writeFile).toHaveBeenCalledExactlyOnceWith(
    '/Folder/file.bin',
    expect.any(ReadableStream),
    {
      name: 'file.bin',
      type: 'application/octet-stream',
      size: 3,
      directory: '/Folder',
      createdAt: 7,
      updatedAt: 7
    }
  )
  expect('authenticate' in f.source).toBe(false)
  expect('listFolder' in f.source).toBe(false)
  expect('initialize' in f.target).toBe(false)
  expect('finalize' in f.target).toBe(false)
})
it('persists a separately reviewed output and writes exactly its file fields', async () => {
  const f = fixture()
  const selected = { ...f.file, mimeType: null, modifiedTime: null }
  f.source.getMetadata.mockResolvedValue(selected)
  const project = vi.fn(async () => ({
    name: selected.name,
    type: 'image/png',
    size: selected.size,
    directory: '/Folder',
    createdAt: 123,
    updatedAt: 123,
    typeBasis: 'signature' as const,
    timeBasis: 'import-time' as const
  }))
  const plan = await f.jobs.prepareBytes(
    f.source,
    f.target,
    [selected],
    'chosen',
    project
  )
  expect(project).toHaveBeenCalledWith(selected, expect.any(Number))
  expect((await readStoredCheckpoint(f.storage, plan.id))!.version).toBe(0)
  expect(plan.items[0]!.selection).toMatchObject({
    file: { mimeType: null, modifiedTime: null },
    output: { type: 'image/png', typeBasis: 'signature' }
  })
  await f.jobs.executeBytes(plan, f.source, f.target)
  expect(f.target.writeFile).toHaveBeenCalledExactlyOnceWith(
    '/Folder/file.bin',
    expect.any(ReadableStream),
    {
      name: 'file.bin',
      type: 'image/png',
      size: 3,
      directory: '/Folder',
      createdAt: 123,
      updatedAt: 123
    }
  )
})
it('persists the Sia destination identity only after a successful v4 write', async () => {
  const f = fixture()
  const originalWrite = f.target.writeFile.getMockImplementation()!
  const receipt = {
    metadataId: 'original-metadata',
    contentHash: `sha256:${'a'.repeat(64)}` as const
  }
  f.target.writeFile.mockImplementation(async (...args) => ({
    ...(await originalWrite(...args)),
    receipt
  }))
  const plan = await f.jobs.prepareBytes(
    f.source,
    f.target,
    [f.file],
    'chosen',
    async () => ({
      name: f.file.name,
      type: 'application/octet-stream',
      size: f.file.size,
      directory: '/Folder',
      createdAt: 7,
      updatedAt: 7,
      typeBasis: 'reported',
      timeBasis: 'source'
    })
  )
  expect(
    (await readStoredCheckpoint(f.storage, plan.id))!.plan.items[0]!.receipt
  ).toBeUndefined()
  await f.jobs.executeBytes(plan, f.source, f.target)
  const durable = (await readStoredCheckpoint(f.storage, plan.id))!
  expect(durable.plan.items[0]).toMatchObject({
    objectId: 'stored',
    outcome: { kind: OUTCOME.committed },
    receipt
  })
})
it('refuses changed v4 output without touching source bytes or destination', async () => {
  const f = fixture()
  const plan = await f.jobs.prepareBytes(
    f.source,
    f.target,
    [f.file],
    'chosen',
    async () => ({
      name: f.file.name,
      type: 'image/png',
      size: f.file.size,
      directory: '/Folder',
      createdAt: 7,
      updatedAt: 7,
      typeBasis: 'signature',
      timeBasis: 'source'
    })
  )
  if (
    plan.items[0]?.selection.kind !== SelectionKind.File ||
    !plan.items[0]!.selection.output
  )
    throw new Error('Missing reviewed output fixture')
  plan.items[0]!.selection.output.type = 'image/jpeg'
  await expect(f.jobs.executeBytes(plan, f.source, f.target)).rejects.toThrow(
    'Saved transfer changed'
  )
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.target.writeFile).not.toHaveBeenCalled()
})
it('blocks a changed undated source revision before reading bytes', async () => {
  const f = fixture()
  const selected = { ...f.file, modifiedTime: null, mimeType: null }
  const plan = await f.jobs.prepareBytes(
    f.source,
    f.target,
    [selected],
    'chosen',
    async () => ({
      name: selected.name,
      type: 'image/png',
      size: selected.size,
      directory: '/Folder',
      createdAt: 123,
      updatedAt: 123,
      typeBasis: 'signature',
      timeBasis: 'import-time'
    })
  )
  f.source.getMetadata.mockResolvedValue({
    ...selected,
    revision: 'changed-since-review'
  })
  await f.jobs.executeBytes(plan, f.source, f.target)
  expect(f.jobs.getSnapshot()?.progress).toMatchObject({
    failedCount: 1,
    completedCount: 0
  })
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.target.writeFile).not.toHaveBeenCalled()
})
it('blocks an undated source without a revision or checksum before any write', async () => {
  const f = fixture()
  const selected = { ...f.file, modifiedTime: null }
  delete selected.revision
  delete selected.checksums
  delete selected.hash
  await expect(
    f.jobs.prepareBytes(f.source, f.target, [selected], 'chosen', async () => ({
      name: selected.name,
      type: 'application/octet-stream',
      size: selected.size,
      directory: '/Folder',
      createdAt: 123,
      updatedAt: 123,
      typeBasis: 'unknown',
      timeBasis: 'import-time'
    }))
  ).rejects.toThrow('no original date or other reliable change information')
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.target.writeFile).not.toHaveBeenCalled()
})
it('captures selected files and names before awaiting authenticated observations', async () => {
  const f = fixture()
  const observation = deferred<EndpointBinding>()
  f.source.describe.mockReturnValue(observation.promise)
  const selected = [structuredClone(f.file)]
  const preparing = f.jobs.prepareBytes(f.source, f.target, selected, 'chosen')
  selected[0]!.checksums![0]!.value = 'mutated'
  selected[0]!.revision = 'mutated'
  selected[0]!.name = 'other.bin'
  selected.push(structuredClone(f.file))
  f.application.name = 'other-target'
  f.source.name = 'other-source'
  observation.resolve(f.sourceBinding)
  const plan = await preparing
  expect(plan.source.adapter).toBe('source')
  expect(plan.destination.adapter).toBe('sink')
  expect(plan.itemCount).toBe(1)
  expect(plan.items[0]!.selection.file).toEqual(f.file)
})
it('detaches source and destination binding observations from client-owned objects', async () => {
  const f = fixture()
  const source = structuredClone(f.sourceBinding)
  const destination = structuredClone(f.destinationBinding)
  f.source.describe.mockResolvedValue(source)
  f.target.describe.mockImplementation(async () => {
    source.principal = 'changed-during-query'
    return destination
  })
  const plan = await f.jobs.prepareBytes(f.source, f.target, [f.file], 'chosen')
  destination.principal = 'changed-after-query'
  expect(plan.source).toEqual(f.sourceBinding)
  expect(plan.destination).toEqual(f.destinationBinding)
  expect((await readStoredCheckpoint(f.storage, plan.id))!.plan).toMatchObject({
    source: plan.source,
    destination: plan.destination
  })
})
it.each([false, true])(
  'serializes destination observations and recovers its queue after failure=%s',
  async (fails) => {
    const f = fixture()
    const first = deferred<EndpointBinding>()
    let busy = false
    let calls = 0
    f.target.describe.mockImplementation(async () => {
      if (busy) throw new Error('Overlapping native descriptor query')
      busy = true
      try {
        return ++calls === 1
          ? await first.promise
          : { ...f.destinationBinding, principal: 'second' }
      } finally {
        busy = false
      }
    })
    const a = f.jobs.prepareBytes(f.source, f.target, [f.file], 'chosen').then(
      (plan) => plan,
      (error: unknown) => error
    )
    const b = f.jobs.prepareBytes(f.source, f.target, [f.file], 'chosen')
    try {
      await vi.waitFor(() => expect(f.target.describe).toHaveBeenCalledTimes(1))
      expect(f.source.readFile).not.toHaveBeenCalled()
    } finally {
      if (fails) first.reject(new Error('First observation failed'))
      else first.resolve(f.destinationBinding)
    }
    if (fails)
      expect(await a).toMatchObject({ message: 'First observation failed' })
    else
      expect(await a).toMatchObject({
        destination: f.destinationBinding
      })
    expect((await b).destination.principal).toBe('second')
    expect(f.target.describe).toHaveBeenCalledTimes(2)
  }
)
it.each(['path', 'duplicate', 'size'] as const)(
  'rejects invalid reviewed %s before endpoint queries or storage writes',
  async (invalid) => {
    const f = fixture()
    const selected = [structuredClone(f.file)]
    if (invalid === 'path') selected[0]!.path = '/escape/../file.bin'
    if (invalid === 'duplicate') selected.push(structuredClone(f.file))
    if (invalid === 'size') selected[0]!.size = -1 as FileResource['size']
    await expect(
      f.jobs.prepareBytes(f.source, f.target, selected)
    ).rejects.toThrow(/reviewed|ambiguous/)
    expect(f.source.describe).not.toHaveBeenCalled()
    expect(f.target.describe).not.toHaveBeenCalled()
    expect(f.leasing).not.toHaveBeenCalled()
    expect(await f.storage.getKeys()).toEqual([])
  }
)
it.each(['missing-source', 'missing-target', 'invalid'] as const)(
  'refuses %s endpoint evidence without recording a job',
  async (failure) => {
    const f = fixture()
    if (failure === 'invalid')
      f.target.describe.mockResolvedValue({
        ...f.destinationBinding,
        namespace: ''
      })
    const source =
      failure === 'missing-source' ? { name: f.source.name } : f.source
    const target =
      failure === 'missing-target'
        ? { getAppMeta: f.target.getAppMeta }
        : f.target
    await expect(
      f.jobs.prepareBytes(source as FileReader, target as FileWriter, [f.file])
    ).rejects.toThrow(/binding/)
    expect(f.leasing).not.toHaveBeenCalled()
    expect(await f.storage.getKeys()).toEqual([])
    expect(f.source.readFile).not.toHaveBeenCalled()
    expect(f.target.writeFile).not.toHaveBeenCalled()
  }
)
it('allocates distinct fresh jobs and rejects executing a cloud plan through the reference route', async () => {
  const f = fixture()
  const a = await f.jobs.prepareBytes(f.source, f.target, [f.file], 'chosen')
  const before = await readStoredCheckpoint(f.storage, a.id)
  const b = await f.jobs.prepareBytes(f.source, f.target, [f.file], 'chosen')
  expect(a.id).not.toBe(b.id)
  expect(await readStoredCheckpoint(f.storage, a.id)).toEqual(before)
  const client: ReferenceCopyClient = {
    describe: vi.fn(),
    inspect: vi.fn(),
    copy: vi.fn()
  }
  await expect(f.jobs.executeReference(a, client)).rejects.toThrow(
    'reference mechanism'
  )
  expect(client.describe).not.toHaveBeenCalled()
  expect(client.copy).not.toHaveBeenCalled()
})
it('measures a converted source before review so the plan carries a real length', async () => {
  const f = fixture()
  const document: FileResource = {
    ...f.file,
    name: 'Plan.docx',
    path: '/Folder/Plan.docx',
    size: (10 * 1024 * 1024) as FileResource['size'],
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    converted: {
      from: 'application/vnd.google-apps.document',
      label: 'Google Doc'
    }
  }
  const measureFile = vi.fn(async () => 1_234 as FileResource['size'])

  const plan = await f.jobs.prepareBytes(
    { ...f.source, measureFile },
    f.target,
    [document],
    'chosen'
  )

  expect(measureFile).toHaveBeenCalledWith('file', undefined)
  expect(
    plan.items[0]!.selection.kind === SelectionKind.File &&
      plan.items[0]!.selection.file.size
  ).toBe(1_234)
  expect(plan.totalSize).toBe(1_234)
  // The reviewed intent is what a resume reads back, so the measured length is
  // what has to be stored.
  const saved = (await readStoredCheckpoint(f.storage, plan.id))!
  expect(
    saved.plan.items[0]!.selection.kind === SelectionKind.File &&
      saved.plan.items[0]!.selection.file.size
  ).toBe(1_234)
})

it('writes the measured length even when the source only re-reads its bound', async () => {
  const f = fixture()
  const document: FileResource = {
    ...f.file,
    name: 'Plan.docx',
    path: '/Folder/Plan.docx',
    size: (10 * 1024 * 1024) as FileResource['size'],
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    converted: {
      from: 'application/vnd.google-apps.document',
      label: 'Google Doc'
    }
  }
  // The source keeps reporting the bound: reading a document back does not
  // produce its bytes again. The destination is promised the measured length.
  f.source.getMetadata.mockImplementation(async () => structuredClone(document))
  const plan = await f.jobs.prepareBytes(
    { ...f.source, measureFile: async () => 3 as FileResource['size'] },
    f.target,
    [document],
    'chosen'
  )

  await f.jobs.executeBytes(plan, f.source, f.target)

  expect(f.target.writeFile).toHaveBeenCalledExactlyOnceWith(
    '/Folder/Plan.docx',
    expect.anything(),
    expect.objectContaining({ size: 3 })
  )
  expect(f.jobs.getSnapshot()).toMatchObject({
    status: ExecutionStatus.Completed
  })
})

it('refuses to review a conversion its source cannot measure', async () => {
  const f = fixture()
  const document: FileResource = {
    ...f.file,
    converted: {
      from: 'application/vnd.google-apps.document',
      label: 'Google Doc'
    }
  }
  await expect(
    f.jobs.prepareBytes(f.source, f.target, [document])
  ).rejects.toThrow(/cannot prepare its bytes/)
  expect(await f.storage.getKeys()).toEqual([])
})

it('refuses a conversion that produced nothing', async () => {
  const f = fixture()
  const document: FileResource = {
    ...f.file,
    converted: {
      from: 'application/vnd.google-apps.document',
      label: 'Google Doc'
    }
  }
  await expect(
    f.jobs.prepareBytes(
      { ...f.source, measureFile: async () => 0 as FileResource['size'] },
      f.target,
      [document]
    )
  ).rejects.toThrow(/produced no bytes/)
})

it('inspects a large selection a few files at a time', async () => {
  const f = fixture()
  // A selection of thousands is read one sample at a time per file, and every sample
  // holds an open stream on the source: asking for all of them at once is what a
  // browser refuses, with an error of its own that names no file.
  const files = Array.from({ length: INSPECTION_READS * 3 }, (_, index) => ({
    ...f.file,
    id: `file-${index}`,
    name: `file-${index}.bin`,
    path: `/Folder/file-${index}.bin`
  }))
  let inFlight = 0
  let peak = 0
  const project = vi.fn(async (file: FileResource) => {
    inFlight += 1
    peak = Math.max(peak, inFlight)
    await new Promise((resolve) => setTimeout(resolve, 5))
    inFlight -= 1
    return {
      name: file.name,
      type: 'application/octet-stream',
      size: file.size,
      directory: '/Folder',
      createdAt: 7,
      updatedAt: 7,
      typeBasis: 'reported' as const,
      timeBasis: 'source' as const
    }
  })
  const plan = await f.jobs.prepareBytes(
    f.source,
    f.target,
    files,
    'chosen',
    project
  )
  expect(plan.itemCount).toBe(files.length)
  expect(peak).toBeLessThanOrEqual(INSPECTION_READS)
  // One at a time would still be a review nobody waits for.
  expect(peak).toBeGreaterThan(1)
})

function selection(
  f: ReturnType<typeof fixture>,
  length: number
): FileResource[] {
  return Array.from({ length }, (_, index) => ({
    ...f.file,
    id: `file-${index}`,
    name: `file-${index}.bin`,
    path: `/Folder/file-${index}.bin`
  }))
}

/** The review's own inspection, refusing exactly the files it is handed. */
function refusing(refuse: (file: FileResource) => boolean) {
  return async (file: FileResource) => {
    if (refuse(file)) throw new TypeError('The source returned no bytes')
    return {
      name: file.name,
      type: 'application/octet-stream',
      size: file.size,
      directory: '/Folder',
      createdAt: 7,
      updatedAt: 7,
      typeBasis: 'reported' as const,
      timeBasis: 'source' as const
    }
  }
}

it('keeps a file the source would not open as a skipped item and reviews the rest', async () => {
  const f = fixture()
  const files = selection(f, 3)
  const project = vi.fn(refusing((file) => file.id === 'file-1'))
  const plan = await f.jobs.prepareBytes(
    f.source,
    f.target,
    files,
    'chosen',
    project
  )
  // The plan is the selection: the file the source would not read is still one of
  // the three, recorded as settled, so every count that reads items reads 3.
  expect(plan.itemCount).toBe(3)
  expect(plan.items.map((item) => item.state)).toEqual([
    ItemState.Pending,
    ItemState.Skipped,
    ItemState.Pending
  ])
  expect(plan.items[1]).toMatchObject({
    outcome: {
      kind: OUTCOME.knownNotCommitted,
      reason: NOT_COMMITTED.sourceReadFailed
    },
    error: 'The source returned no bytes'
  })
  expect(plan.items[1]!.selection).not.toHaveProperty('output')
  // What a run will send is the two files it can read, so a bar that counted the
  // third would promise progress nothing can make.
  expect(plan.totalSize).toBe(f.file.size * 2)
  const saved = (await readStoredCheckpoint(f.storage, plan.id))!
  expect(saved.plan.items).toHaveLength(3)
  expect(saved.plan.items[1]).toMatchObject({
    state: ItemState.Skipped,
    outcome: { reason: NOT_COMMITTED.sourceReadFailed }
  })
})

it('records a refusal with no message at all as a file it would not read', async () => {
  const f = fixture()
  const plan = await f.jobs.prepareBytes(
    f.source,
    f.target,
    selection(f, 1),
    'chosen',
    async () => {
      throw new Error('')
    }
  )
  expect(plan.items[0]).toMatchObject({
    error: 'The source would not read this file'
  })
})

it('finishes a review whose every file the source would not read', async () => {
  const f = fixture()
  const plan = await f.jobs.prepareBytes(
    f.source,
    f.target,
    selection(f, 2),
    'chosen',
    refusing(() => true)
  )
  expect(plan.items.every((item) => item.state === ItemState.Skipped)).toBe(
    true
  )
  await f.jobs.finishWithoutWrites(plan)
  expect(await f.storage.getItem(`review-finished:${plan.id}`)).toEqual({
    version: 1,
    jobId: plan.id
  })
})

it('does not review a cancellation as a folder of unreadable files', async () => {
  const f = fixture()
  const controller = new AbortController()
  const reason = new Error('Review superseded')
  const plan = f.jobs.prepareBytes(
    f.source,
    f.target,
    selection(f, 4),
    'chosen',
    async () => {
      controller.abort(reason)
      throw new TypeError('The source returned no bytes')
    },
    controller.signal
  )
  await expect(plan).rejects.toThrow(reason)
  // A superseded review saves nothing: the record would be an import for a screen
  // nobody is looking at, so no write happens at all.
  expect(await f.storage.getKeys()).toEqual([])
})

it('stops reviewing once the source refuses a run of files in a row', async () => {
  const f = fixture()
  const files = selection(f, REFUSAL_RUN)
  const project = vi.fn(refusing(() => true))
  const stopped = await f.jobs
    .prepareBytes(f.source, f.target, files, 'chosen', project)
    .catch((error: unknown) => error as Error)
  expect(stopped).toMatchObject({
    message: `The source could not read ${REFUSAL_RUN} files in a row, so this review stopped`
  })
  // The refusal that ended the review is the reason it ended, so the person can see
  // what the source actually said.
  expect((stopped as Error).cause).toBeInstanceOf(TypeError)
  expect(project).toHaveBeenCalledTimes(REFUSAL_RUN)
  expect(await f.storage.getKeys()).toEqual([])
})

it('keeps reviewing when the source refuses files that are not neighbours', async () => {
  const f = fixture()
  const files = selection(f, REFUSAL_RUN * 2)
  // Every other file is refused: a review that is still reading is still reading, so
  // the run is never reached however many refusals there are in total.
  const plan = await f.jobs.prepareBytes(
    f.source,
    f.target,
    files,
    'chosen',
    refusing((file) => Number(file.id.split('-')[1]) % 2 === 1)
  )
  expect(plan.itemCount).toBe(files.length)
  expect(
    plan.items.filter(
      (item) => item.state === ItemState.Skipped && !item.attemptId
    )
  ).toHaveLength(REFUSAL_RUN)
})
