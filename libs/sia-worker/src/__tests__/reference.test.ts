import { expect, it, vi } from 'vitest'
import { createWorkerApi } from './test-utils/controlled-factory'
import { createSiaPackedWriter } from '../binding'

async function fixture() {
  const remote = new Uint8Array([0, 255, 19])
  const destination: number[][] = []
  const handles: { free: ReturnType<typeof vi.fn> }[] = []
  const sdk = (appId: string) => ({
    account: async () => ({
      accountKey: 'account',
      app: { id: appId },
      maxPinnedData: 0n,
      pinnedData: 0n,
      remainingStorage: 0n
    }),
    appKey: () => ({ publicKey: () => `credential-${appId}` }),
    object: vi.fn(async (id: string) => {
      if (id !== 'native') throw new Error('not authorized/found')
      let metadata = remote.slice()
      const handle = {
        id: (): string => id,
        size: () => 0,
        metadata: () => metadata.slice(),
        updateMetadata: (bytes: Uint8Array) => {
          metadata = bytes.slice()
        },
        free: vi.fn()
      }
      handles.push(handle)
      return handle
    }),
    pinObject: vi.fn(
      async (object: {
        id(): string
        size(): number
        metadata(): Uint8Array
        updateMetadata(bytes: Uint8Array): void
      }) => {
        destination.push(Array.from(object.metadata()))
      }
    ),
    uploadPacked: vi.fn(() => {
      throw new Error('no upload')
    }),
    updateObjectMetadata: vi.fn(() => {
      throw new Error('no source RPC update')
    }),
    download: vi.fn(() => {
      throw new Error('no download')
    })
  })
  const source = sdk('00'.repeat(32)),
    target = sdk('01'.repeat(32))
  const app = (byte: number) => ({
    id: new Uint8Array(32).fill(byte),
    name: 'same display name',
    description: '',
    serviceUrl: 'https://example.invalid'
  })
  const api = createWorkerApi({
    initialize: async () => {},
    generateRecoveryPhrase: () => '',
    builder: (endpoint, a) => ({
      requestConnection: async () => {},
      responseUrl: () => '',
      waitForApproval: async () => {},
      register: async () =>
        createSiaPackedWriter(a.id[0] === 0 ? source : target, endpoint, a),
      reconnect: async () =>
        createSiaPackedWriter(a.id[0] === 0 ? source : target, endpoint, a)
    })
  })
  const { id: s } = await api.reconnect(
      'https://example.invalid',
      app(0),
      new Uint8Array(32)
    ),
    { id: d } = await api.reconnect(
      'https://example.invalid',
      app(1),
      new Uint8Array(32)
    )
  const bindings = {
    source: await api.describe(s),
    destination: await api.describe(d)
  }
  return {
    api,
    s,
    d,
    source,
    target,
    bindings,
    remote,
    destination,
    app,
    handles
  }
}
it('resolves via authorized source and pins at destination with opaque metadata, no byte path', async () => {
  const f = await fixture()
  const descriptor = await f.api.inspectReference(f.s, f.d, 'native')
  expect(descriptor).toEqual({
    objectId: 'native',
    size: 0,
    metadata: [0, 255, 19]
  })
  const result = await f.api.copyReference(f.s, f.d, f.bindings, descriptor, {
    metadata: { kind: 'preserve' },
    conflict: 'allow-native-upsert'
  })
  expect(result).toEqual({ success: true, objectId: 'native' })
  expect(f.destination).toEqual([[0, 255, 19]])
  expect(f.source.object).toHaveBeenCalledWith('native')
  expect(f.target.object).not.toHaveBeenCalled()
  expect(f.source.pinObject).not.toHaveBeenCalled()
  expect(f.source.download).not.toHaveBeenCalled()
  expect(f.target.uploadPacked).not.toHaveBeenCalled()
  expect(f.source.updateObjectMetadata).not.toHaveBeenCalled()
  expect(Array.from(f.remote)).toEqual([0, 255, 19])
})
it('replacement is operation-local even when destination partially associates slabs then loses reply', async () => {
  const f = await fixture()
  const descriptor = await f.api.inspectReference(f.s, f.d, 'native')
  f.target.pinObject.mockImplementation(async (object) => {
    f.destination.push(Array.from(object.metadata()))
    throw new Error('partial slabs/lost reply')
  })
  const result = await f.api.copyReference(f.s, f.d, f.bindings, descriptor, {
    metadata: { kind: 'replace', bytes: [222, 0] },
    conflict: 'allow-native-upsert'
  })
  expect(result).toMatchObject({
    success: false,
    effect: 'unknown',
    observedObjectId: 'native',
    acknowledgedObjectIds: []
  })
  expect(f.destination).toEqual([[222, 0]])
  expect(Array.from((await f.source.object('native')).metadata())).toEqual([
    0, 255, 19
  ])
  expect(f.target.pinObject).toHaveBeenCalledTimes(1)
})
it('rejects changed metadata, foreign addresses, wrong bindings and same source namespace before pin', async () => {
  const f = await fixture()
  const descriptor = await f.api.inspectReference(f.s, f.d, 'native')
  f.remote[0] = 1
  expect(
    await f.api.copyReference(f.s, f.d, f.bindings, descriptor, {
      metadata: { kind: 'preserve' },
      conflict: 'allow-native-upsert'
    })
  ).toMatchObject({ success: false, effect: 'not-committed' })
  await expect(
    f.api.inspectReference('foreign', f.d, 'native')
  ).rejects.toThrow('Unknown')
  await expect(f.api.inspectReference(f.s, f.s, 'native')).rejects.toThrow()
  expect(
    await f.api.copyReference(
      f.s,
      f.d,
      { ...f.bindings, source: { ...f.bindings.source, principal: 'foreign' } },
      descriptor,
      { metadata: { kind: 'preserve' }, conflict: 'allow-native-upsert' }
    )
  ).toMatchObject({ effect: 'not-committed' })
  expect(f.target.pinObject).not.toHaveBeenCalled()
})

it('requires deliberate native-upsert acknowledgement and rejects unsupported deployment/capability', async () => {
  const f = await fixture()
  const descriptor = await f.api.inspectReference(f.s, f.d, 'native')
  const unsupported = (
    await f.api.reconnect('https://other.invalid', f.app(1), new Uint8Array(32))
  ).id
  await expect(
    f.api.inspectReference(f.s, unsupported, 'native')
  ).rejects.toThrow('domain')
  const result = await f.api.copyReference(f.s, f.d, f.bindings, descriptor, {
    metadata: { kind: 'preserve' }
  } as never)
  expect(result).toMatchObject({ success: false, effect: 'not-committed' })
  expect(f.target.pinObject).not.toHaveBeenCalled()
  await expect(f.api.inspectReference(f.s, f.d, 'unavailable')).rejects.toThrow(
    'not authorized/found'
  )
  await f.api.retire()
  await expect(f.api.inspectReference(f.s, f.d, 'native')).rejects.toThrow(
    'retiring'
  )
})
it('replacement success uses a fresh operation handle without changing prior source observations', async () => {
  const f = await fixture()
  const retainedSource = await f.source.object('native')
  const descriptor = await f.api.inspectReference(f.s, f.d, 'native')
  await f.api.copyReference(f.s, f.d, f.bindings, descriptor, {
    metadata: { kind: 'replace', bytes: [] },
    conflict: 'allow-native-upsert'
  })
  expect(f.destination).toEqual([[]])
  expect(Array.from(retainedSource.metadata())).toEqual([0, 255, 19])
  expect(Array.from((await f.source.object('native')).metadata())).toEqual([
    0, 255, 19
  ])
})
it('answers an inspection during a copy and retires only after the destination pin settles', async () => {
  const f = await fixture()
  const descriptor = await f.api.inspectReference(f.s, f.d, 'native')
  let release!: () => void
  f.target.pinObject.mockImplementation(
    async () =>
      new Promise<void>((r) => {
        release = r
      })
  )
  const copying = f.api.copyReference(f.s, f.d, f.bindings, descriptor, {
    metadata: { kind: 'preserve' },
    conflict: 'allow-native-upsert'
  })
  await vi.waitFor(() => expect(release).toBeDefined())
  expect((await f.api.inspectReference(f.s, f.d, 'native')).objectId).toBe(
    'native'
  )
  let retired = false
  const retiring = f.api.retire().then(() => {
    retired = true
  })
  await Promise.resolve()
  expect(retired).toBe(false)
  release()
  await copying
  await retiring
  expect(retired).toBe(true)
})
it('missing authenticated reference capability rejects rather than falling back to bytes', async () => {
  const writer = { writePacked: vi.fn(), describe: vi.fn() }
  const api = createWorkerApi({
    initialize: async () => {},
    generateRecoveryPhrase: () => '',
    builder: () => ({
      requestConnection: async () => {},
      responseUrl: () => '',
      waitForApproval: async () => {},
      register: async () => writer,
      reconnect: async () => writer
    })
  })
  const { id } = await api.reconnect(
    'https://example.invalid',
    { id: new Uint8Array(32), name: '', description: '', serviceUrl: '' },
    new Uint8Array(32)
  )
  await expect(api.inspectReference(id, id, 'native')).rejects.toThrow(
    'capability unavailable'
  )
  expect(writer.writePacked).not.toHaveBeenCalled()
})
it('source access loss during fresh resolution is known not committed and never reaches destination', async () => {
  const f = await fixture()
  const descriptor = await f.api.inspectReference(f.s, f.d, 'native')
  f.source.object.mockRejectedValue(new Error('source authorization lost'))
  expect(
    await f.api.copyReference(f.s, f.d, f.bindings, descriptor, {
      metadata: { kind: 'preserve' },
      conflict: 'allow-native-upsert'
    })
  ).toMatchObject({
    success: false,
    effect: 'not-committed',
    acknowledgedObjectIds: []
  })
  expect(f.target.pinObject).not.toHaveBeenCalled()
  expect(f.target.uploadPacked).not.toHaveBeenCalled()
})
it('answers with the copy it decided even when the native release throws', async () => {
  const f = await fixture()
  f.source.object.mockImplementation(async () => ({
    id: () => 'native',
    size: () => 0,
    metadata: () => new Uint8Array([0, 255, 19]),
    updateMetadata: (_bytes: Uint8Array) => {},
    free: vi.fn(() => {
      throw new Error('native release failed')
    })
  }))
  // The inspection reads values out of the handle; releasing it is not part of the answer.
  const descriptor = await f.api.inspectReference(f.s, f.d, 'native')
  f.target.pinObject.mockImplementation(async () => {
    throw new Error('lost reply')
  })
  const result = await f.api.copyReference(f.s, f.d, f.bindings, descriptor, {
    metadata: { kind: 'preserve' },
    conflict: 'allow-native-upsert'
  })
  // The pin may have committed, and a failed cleanup cannot make that answer safer.
  expect(result).toMatchObject({ success: false, effect: 'unknown' })
})

it('a source resolution returning another native identity cannot replace the reviewed selector', async () => {
  const f = await fixture()
  f.source.object.mockImplementation(async () => ({
    id: () => 'other',
    size: () => 0,
    metadata: () => new Uint8Array([0, 255, 19]),
    updateMetadata() {},
    free: vi.fn()
  }))
  await expect(f.api.inspectReference(f.s, f.d, 'native')).rejects.toThrow(
    'selector'
  )
  expect(f.target.pinObject).not.toHaveBeenCalled()
})

it('releases each native handle it resolves, once, and never again at retirement', async () => {
  const f = await fixture()
  const descriptor = await f.api.inspectReference(f.s, f.d, 'native')
  // An inspection reads the handle and lets it go: a session that kept every one
  // would hold their slabs until it closed.
  expect(f.handles).toHaveLength(1)
  expect(f.handles[0]!.free).toHaveBeenCalledOnce()
  await f.api.copyReference(f.s, f.d, f.bindings, descriptor, {
    metadata: { kind: 'preserve' },
    conflict: 'allow-native-upsert'
  })
  expect(f.handles).toHaveLength(2)
  expect(f.handles[1]!.free).toHaveBeenCalledOnce()
  await f.api.retire()
  expect(f.handles[0]!.free).toHaveBeenCalledOnce()
  expect(f.handles[1]!.free).toHaveBeenCalledOnce()
})
