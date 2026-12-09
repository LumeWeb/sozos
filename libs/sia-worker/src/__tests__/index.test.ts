import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
import {
  delay,
  type PackedMetadataDraft,
  type Span,
  STAGE
} from '@sozos/contracts'
import { createProfile } from '@sozos/performance'
import { SiaStorageWriter } from '@sozos/sia-storage'
import { createWorkerApi } from './test-utils/controlled-factory'
import { createSiaPackedWriter } from '../binding'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { SessionCapabilities, WorkerApi } from '..'
const draft: PackedMetadataDraft = {
  id: 'prepared',
  name: 'a',
  type: 'text/plain',
  directory: '',
  size: 1 as never,
  createdAt: 1,
  updatedAt: 1
}
const shards = { dataShards: 1, parityShards: 1 }
const sessionHandoff = (
  id: string,
  capabilities: SessionCapabilities = {
    writePacked: true,
    writeGroup: true,
    inspectExisting: true,
    deleteObject: true,
    account: true
  }
) => ({ id, capabilities })
const boundary = vi.hoisted(() => ({
  api: {
    initSia: vi.fn(),
    connect: vi.fn(),
    waitForApproval: vi.fn(),
    register: vi.fn(),
    reconnect: vi.fn(),
    generateRecoveryPhrase: vi.fn(),
    takeSpans: vi.fn(async (): Promise<readonly Span[]> => []),
    writePacked: vi.fn(),
    writeGroupPacked: vi.fn(),
    capabilities: vi.fn(),
    inspectExisting: vi.fn(),
    deleteObject: vi.fn(),
    account: vi.fn(),
    inspectReference: vi.fn(),
    copyReference: vi.fn(),
    describe: vi.fn(),
    retire: vi.fn()
  }
}))
class MockWorker {
  terminate = vi.fn()
  postMessage = vi.fn()
  addEventListener = vi.fn()
  removeEventListener = vi.fn()
}
import type * as comlink from 'comlink'
vi.stubGlobal('Worker', MockWorker)
vi.mock('comlink', async (original) => ({
  ...(await original<typeof comlink>()),
  wrap: vi.fn(() => boundary.api)
}))
const { BrowserSiaTransport } = await import('..')
const app = {
  id: new Uint8Array(32),
  name: 'Tests',
  description: 'Synthetic',
  serviceUrl: 'https://example.invalid'
}
const binding = (account: string) => ({
  adapter: 'sia-storage',
  deployment: 'https://example.invalid',
  principal: account,
  namespace: 'app',
  root: 'objects',
  applicationId: 'app',
  credentialPublicId: `${account}-credential`
})
function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}
describe('BrowserSiaTransport', () => {
  let transport: InstanceType<typeof BrowserSiaTransport>, worker: MockWorker
  beforeEach(() => {
    vi.resetAllMocks()
    worker = new MockWorker()
    transport = new BrowserSiaTransport(
      'https://indexd.example.invalid',
      worker as unknown as Worker
    )
    boundary.api.connect.mockResolvedValue({
      connectionId: 'connection-A',
      approvalUrl: 'https://approval.invalid'
    })
    boundary.api.register.mockResolvedValue(sessionHandoff('session-A'))
    boundary.api.reconnect.mockResolvedValue(sessionHandoff('session-B'))
    boundary.api.retire.mockResolvedValue(undefined)
  })
  afterEach(() => transport.dispose())
  it('gives a progress sink only the upload it asked about', () => {
    const mine = vi.fn()
    transport.onWriteProgress(mine, 'upload-one')
    const listener = worker.addEventListener.mock.calls[0]![1] as (event: {
      data: unknown
    }) => void
    const progress = {
      parts: 1,
      totalParts: 2,
      bytes: 10,
      totalBytes: 20,
      elapsedMs: 5
    }

    listener({ data: { sozosSending: progress, sozosSendingId: 'upload-one' } })
    listener({ data: { sozosSending: progress, sozosSendingId: 'upload-two' } })

    expect(mine).toHaveBeenCalledExactlyOnceWith(progress)
  })

  it('reads the account’s space through the session that was handed over', async () => {
    boundary.api.account.mockResolvedValue({
      limitBytes: 20,
      pinnedBytes: 5,
      freeBytes: 15
    })
    const writer = await register()
    expect(await writer.account!()).toEqual({
      limitBytes: 20,
      pinnedBytes: 5,
      freeBytes: 15
    })
    expect(boundary.api.account).toHaveBeenCalledExactlyOnceWith('session-A')
  })

  it('reference facades reject foreign owners rather than treating authenticated-looking descriptors as capabilities', async () => {
    const local = await transport.reconnect(new Uint8Array(32), app)
    const other = new BrowserSiaTransport(
      'https://example.invalid',
      new MockWorker() as unknown as Worker
    )
    try {
      const foreign = await other.reconnect(new Uint8Array(32), app)
      expect(() => transport.referenceCopy(local, foreign)).toThrow(
        'same worker owner'
      )
      expect(() =>
        transport.referenceCopy(local, { writePacked: vi.fn() })
      ).toThrow('same worker owner')
      transport.dispose()
      expect(() => transport.referenceCopy(local, local)).toThrow('disposed')
    } finally {
      other.dispose()
    }
  })
  async function register() {
    await transport.connect(app)
    await transport.waitForApproval()
    return transport.register('phrase')
  }
  async function deferredReference() {
    const pin = deferred<void>(),
      enteredPin = deferred<void>(),
      retirementReply = deferred<void>(),
      referenceReply = deferred<void>(),
      retirementReplied = deferred<void>()
    let nativeSettled = false
    const committed: { id: string; metadata: number[] }[] = []
    const api = createWorkerApi({
      initialize: async () => {},
      generateRecoveryPhrase: () => 'fixture',
      builder(endpoint, requested) {
        const appId = Array.from(requested.id, (byte) =>
          byte.toString(16).padStart(2, '0')
        ).join('')
        const install = () =>
          createSiaPackedWriter(
            {
              account: async () => ({
                accountKey: 'account',
                app: { id: appId },
                maxPinnedData: 0n,
                pinnedData: 0n,
                remainingStorage: 0n
              }),
              appKey: () => ({ publicKey: () => `credential-${appId}` }),
              async object(id: string) {
                if (requested.id[0] !== 0) throw new Error('wrong source')
                let metadata = new Uint8Array([19, 255])
                return {
                  id: () => id,
                  size: () => 7,
                  metadata: () => metadata.slice(),
                  updateMetadata(bytes: Uint8Array) {
                    metadata = bytes.slice()
                  }
                }
              },
              async pinObject(object: {
                id(): string
                size(): number
                metadata(): Uint8Array
                updateMetadata(bytes: Uint8Array): void
              }) {
                if (requested.id[0] !== 1) throw new Error('wrong destination')
                enteredPin.resolve()
                await pin.promise
                committed.push({
                  id: object.id(),
                  metadata: Array.from(object.metadata())
                })
                nativeSettled = true
              },
              uploadPacked() {
                throw new Error('no upload')
              },
              async updateObjectMetadata() {
                throw new Error('no source metadata RPC')
              }
            },
            endpoint,
            requested
          )
        return {
          requestConnection: async () => {},
          responseUrl: () => '',
          waitForApproval: async () => {},
          register: install,
          reconnect: install
        }
      }
    })
    boundary.api.reconnect.mockImplementation(api.reconnect)
    boundary.api.describe.mockImplementation(api.describe)
    boundary.api.inspectReference.mockImplementation(api.inspectReference)
    const nativeCopies: ReturnType<WorkerApi['copyReference']>[] = []
    boundary.api.copyReference.mockImplementation(
      (...args: Parameters<WorkerApi['copyReference']>) => {
        const copying = api.copyReference(...args)
        nativeCopies.push(copying)
        return copying.then(async (result) => {
          await referenceReply.promise
          return result
        })
      }
    )
    boundary.api.retire.mockImplementation(async () => {
      await api.retire()
      await retirementReply.promise
      retirementReplied.resolve()
    })
    const source = await transport.reconnect(new Uint8Array(32), app)
    const destination = await transport.reconnect(new Uint8Array(32), {
      ...app,
      id: new Uint8Array(32).fill(1)
    })
    const client = transport.referenceCopy(source, destination)
    const bindings = await client.describe(),
      descriptor = await client.inspect('native-reference')
    const copying = client.copy(bindings, descriptor, {
      conflict: 'allow-native-upsert',
      metadata: { kind: 'preserve' }
    })
    await enteredPin.promise
    return {
      pin,
      retirementReply,
      retirementReplied,
      referenceReply,
      copying,
      nativeCopies,
      committed,
      client,
      nativeSettled: () => nativeSettled
    }
  }
  it.each(['reference', 'retirement'] as const)(
    'reference close waits the admitted pin and both replies when %s arrives first',
    async (firstReply) => {
      const f = await deferredReference()
      let closed = false
      const closing = transport.close().then(() => {
        closed = true
      })
      expect(f.nativeSettled()).toBe(false)
      expect(f.committed).toEqual([])
      expect(closed).toBe(false)
      expect(worker.terminate).not.toHaveBeenCalled()
      await expect(f.client.inspect('native-reference')).rejects.toThrow(
        /clos|retir/i
      )
      f.pin.resolve()
      expect(await f.nativeCopies[0]).toEqual({
        success: true,
        objectId: 'native-reference'
      })
      expect(f.committed).toEqual([
        { id: 'native-reference', metadata: [19, 255] }
      ])
      if (firstReply === 'reference') {
        f.referenceReply.resolve()
        expect(await f.copying).toEqual({
          success: true,
          objectId: 'native-reference'
        })
      } else {
        f.retirementReply.resolve()
        await f.retirementReplied.promise
      }
      // Let the first reply and facade observation continuations fully drain; the
      // other reply is gated, and the gate is what holds it.
      await delay()
      expect(closed).toBe(false)
      expect(worker.terminate).not.toHaveBeenCalled()
      f.referenceReply.resolve()
      f.retirementReply.resolve()
      await closing
      expect(closed).toBe(true)
      expect(worker.terminate).toHaveBeenCalledTimes(1)
    }
  )
  it('forced reference disposal rejects its observer as unknown while the admitted native pin can remain pending then commit', async () => {
    const f = await deferredReference()
    const observed = f.copying.catch((error) => error as Error)
    transport.dispose()
    const abandoned = await observed
    expect(abandoned).toBeInstanceOf(Error)
    expect((abandoned as Error).message).toContain('unknown')
    expect(f.nativeSettled()).toBe(false)
    expect(f.committed).toEqual([])
    expect(worker.terminate).toHaveBeenCalledTimes(1)
    f.pin.resolve()
    expect(await f.nativeCopies[0]).toEqual({
      success: true,
      objectId: 'native-reference'
    })
    f.referenceReply.resolve()
    expect(f.nativeSettled()).toBe(true)
    expect(f.committed).toEqual([
      { id: 'native-reference', metadata: [19, 255] }
    ])
    expect(await observed).toBe(abandoned)
    expect((abandoned as Error).message).toContain('unknown')
    expect(boundary.api.copyReference).toHaveBeenCalledTimes(1)
  })
  it('routes read-only inventory through the addressed worker session', async () => {
    await transport.connect(app)
    await transport.waitForApproval()
    const session = await transport.register('phrase')
    boundary.api.inspectExisting.mockResolvedValue([
      { id: 'existing', path: '/file', size: 1 }
    ])
    expect(await session.inspectExisting?.(['/file'])).toEqual([
      { id: 'existing', path: '/file', size: 1 }
    ])
    expect(boundary.api.inspectExisting).toHaveBeenCalledWith('session-A', [
      '/file'
    ])
    expect(boundary.api.writePacked).not.toHaveBeenCalled()
  })
  it('releases the sources it had taken when another stream cannot be taken', async () => {
    await transport.connect(app)
    await transport.waitForApproval()
    const session = await transport.register('phrase')
    const taken = vi.fn(async () => {})
    const first = new ReadableStream<Uint8Array>({
      pull() {},
      cancel: taken
    })
    const locked = new Blob(['a']).stream()
    const reader = locked.getReader()
    await expect(
      session.writeGroup!(
        [
          { metadata: draft, data: first },
          { metadata: draft, data: locked }
        ],
        shards
      )
    ).rejects.toThrow(/locked/i)
    // The producer of a source that was already taken can still be told to stop.
    expect(taken).toHaveBeenCalledOnce()
    expect(boundary.api.writeGroupPacked).not.toHaveBeenCalled()
    reader.releaseLock()
  })

  it('opens a session in one call, so nothing can fail after the session exists', async () => {
    await transport.connect(app)
    await transport.waitForApproval()
    const session = await transport.register('phrase')
    // A second call after registration could only fail into a caller who already has a
    // saved credential and no session to use it with.
    expect(boundary.api.register).toHaveBeenCalledOnce()
    expect(boundary.api.capabilities).not.toHaveBeenCalled()
    expect(Object.keys(session)).toEqual([
      'describe',
      'inspectExisting',
      'account',
      'deleteObject',
      'writePacked',
      'writeGroup'
    ])
  })

  it('leaves a call off the session when the worker does not have it', async () => {
    boundary.api.register.mockResolvedValue(
      sessionHandoff('session-A', {
        writePacked: true,
        writeGroup: true,
        inspectExisting: true,
        deleteObject: false,
        account: false
      })
    )
    await transport.connect(app)
    await transport.waitForApproval()
    const session = await transport.register('phrase')
    // Feature detection decides whether the action exists: a call that only ever
    // answers with a refusal behind the boundary is not a capability.
    expect(Object.keys(session)).toEqual([
      'describe',
      'inspectExisting',
      'writePacked',
      'writeGroup'
    ])
    expect(session.deleteObject).toBeUndefined()
  })
  it('refuses a session whose writer cannot take bytes', async () => {
    boundary.api.register.mockResolvedValue(
      sessionHandoff('session-A', {
        writePacked: false,
        writeGroup: false,
        inspectExisting: true,
        deleteObject: true,
        account: true
      })
    )
    await transport.connect(app)
    await transport.waitForApproval()
    // Every holder of this transport hands a session to a coordinator that writes,
    // so a writer that cannot take bytes has no representation as a session and
    // the transport refuses it.
    await expect(transport.register('phrase')).rejects.toThrow(
      'without a packed writer'
    )
  })

  it('listens for the progress a grouped write posts, and sends the sink nowhere', async () => {
    await transport.connect(app)
    await transport.waitForApproval()
    const session = await transport.register('phrase')
    const reply = deferred<readonly { success: true; objectId: string }[]>()
    boundary.api.writeGroupPacked.mockReturnValue(reply.promise)
    const sent: unknown[] = []
    const writing = session.writeGroup!(
      [
        {
          metadata: draft,
          data: new ReadableStream<Uint8Array>({
            start(c) {
              c.close()
            }
          })
        }
      ],
      { ...shards, onSending: (progress) => sent.push(progress) }
    )
    const listener = worker.addEventListener.mock.calls.find(
      ([type]) => type === 'message'
    )![1] as (event: { data: unknown }) => void
    const progress = {
      parts: 1,
      totalParts: 2,
      bytes: 4,
      totalBytes: 8,
      elapsedMs: 3
    }
    // The call named itself, and the worker echoes that name with every report.
    const asked = boundary.api.writeGroupPacked.mock.calls[0]![2] as {
      progress?: string
    }
    listener({
      data: { sozosSending: progress, sozosSendingId: asked.progress }
    })
    // A report from another upload is not this sink's to show.
    listener({ data: { sozosSending: progress, sozosSendingId: 'other' } })
    reply.resolve([{ success: true, objectId: 'known' }])
    await expect(writing).resolves.toEqual([
      { success: true, objectId: 'known' }
    ])
    // The shard reports reach the caller's sink, and the callback itself stays on this
    // side: a function cannot cross the boundary.
    expect(sent).toEqual([progress])
    expect(boundary.api.writeGroupPacked.mock.calls[0]![2]).not.toHaveProperty(
      'onSending'
    )
  })
  it('keeps legacy connect URL/approval/registration flow while binding all writer RPCs to its opaque session', async () => {
    expect(await transport.connect(app)).toBe('https://approval.invalid')
    await transport.waitForApproval()
    const session = await transport.register('phrase', { existingOnly: true })
    expect(Object.keys(session)).toEqual([
      'describe',
      'inspectExisting',
      'account',
      'deleteObject',
      'writePacked',
      'writeGroup'
    ])
    await session.deleteObject?.('reviewed-current')
    expect(boundary.api.deleteObject).toHaveBeenCalledExactlyOnceWith(
      'session-A',
      'reviewed-current'
    )
    boundary.api.writePacked.mockResolvedValue({
      success: true,
      objectId: 'known'
    })
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.close()
      }
    })
    expect(await session.writePacked(stream, draft, shards)).toEqual({
      success: true,
      objectId: 'known'
    })
    expect(boundary.api.waitForApproval).toHaveBeenCalledWith('connection-A')
    expect(boundary.api.register).toHaveBeenCalledWith(
      'connection-A',
      'phrase',
      { existingOnly: true }
    )
    expect(boundary.api.writePacked).toHaveBeenCalledWith(
      'session-A',
      expect.any(ReadableStream),
      draft,
      shards
    )
  })
  it('keeps first writer independently addressed after second registration and reconnect', async () => {
    const a = await register()
    boundary.api.connect.mockResolvedValue({
      connectionId: 'connection-C',
      approvalUrl: 'https://approval.invalid/C'
    })
    boundary.api.register.mockResolvedValue(sessionHandoff('session-C'))
    const c = await register(),
      b = await transport.reconnect(new Uint8Array(32), app)
    boundary.api.describe.mockImplementation(async (id) => {
      if (!['session-A', 'session-B', 'session-C'].includes(id))
        throw new Error('wrong session')
      return binding(id)
    })
    expect((await a.describe!()).principal).toBe('session-A')
    expect((await b.describe!()).principal).toBe('session-B')
    expect((await c.describe!()).principal).toBe('session-C')
    boundary.api.writePacked.mockImplementation(async (id) => ({
      success: true,
      objectId: id
    }))
    expect(await a.writePacked(new ReadableStream(), draft, shards)).toEqual({
      success: true,
      objectId: 'session-A'
    })
    expect(await b.writePacked(new ReadableStream(), draft, shards)).toEqual({
      success: true,
      objectId: 'session-B'
    })
  })
  it('does not invalidate installed proxies when a new connection fails', async () => {
    const a = await register()
    boundary.api.connect.mockRejectedValue(new Error('denied'))
    await expect(transport.connect(app)).rejects.toThrow('denied')
    boundary.api.describe.mockResolvedValue(binding('A'))
    expect((await a.describe!()).principal).toBe('A')
    expect(boundary.api.describe).toHaveBeenCalledWith('session-A')
  })
  it('admits only one pending interactive connection per facade without retargeting it', async () => {
    await transport.connect(app)
    await expect(transport.connect(app)).rejects.toThrow(/pending|connection/i)
    await transport.waitForApproval()
    await transport.register('phrase')
    expect(boundary.api.connect).toHaveBeenCalledTimes(1)
    expect(boundary.api.register).toHaveBeenCalledWith('connection-A', 'phrase')
    await expect(transport.register('again')).rejects.toThrow(/connection/i)
  })
  it('passes endpoint and app to explicitly addressed reconnect without invalidating a pending connection', async () => {
    await transport.connect(app)
    await transport.reconnect(new Uint8Array(32), app)
    await transport.waitForApproval()
    expect(boundary.api.connect).toHaveBeenCalledWith(
      'https://indexd.example.invalid',
      app
    )
    expect(boundary.api.reconnect).toHaveBeenCalledWith(
      'https://indexd.example.invalid',
      app,
      new Uint8Array(32)
    )
    expect(boundary.api.waitForApproval).toHaveBeenCalledWith('connection-A')
  })
  it('rejects writes after disposal without issuing RPC', async () => {
    const session = await register()
    transport.dispose()
    await expect(
      session.writePacked(new ReadableStream(), draft, shards)
    ).rejects.toThrow('disposed')
    expect(boundary.api.writePacked).not.toHaveBeenCalled()
  })
  it('forced disposal rejects observers as unknown, not as native completion or a retryable destination result', async () => {
    const native = deferred<{ success: true; objectId: string }>()
    let nativeFinished = false
    boundary.api.writePacked.mockReturnValue(
      native.promise.then((value) => {
        nativeFinished = true
        return value
      })
    )
    const session = await register(),
      target = new SiaStorageWriter()
    await target.initialize(session)
    const result = target.writeFile('/a', new ReadableStream(), draft)
    // The destination takes its turn on a microtask; wait for the RPC to be in
    // flight so this measures a started write.
    await vi.waitFor(() => expect(boundary.api.writePacked).toHaveBeenCalled())
    transport.dispose()
    const outcome = await result
    expect(outcome).toMatchObject({
      success: false,
      retryable: false,
      error: expect.stringContaining('unknown')
    })
    expect(outcome.effect).not.toBe('not-committed')
    expect(nativeFinished).toBe(false)
    native.resolve({ success: true, objectId: 'possibly-committed' })
    await Promise.resolve()
    expect(nativeFinished).toBe(true)
  })
  it('orderly close fences new work and waits local admitted write observations before terminating', async () => {
    const native = deferred<{ success: true; objectId: string }>()
    boundary.api.writePacked.mockReturnValue(native.promise)
    const session = await register(),
      writing = session.writePacked(new ReadableStream(), draft, shards)
    void writing.catch(() => {})
    expect(transport.close).toBeTypeOf('function')
    const closing = transport.close()
    await expect(session.describe!()).rejects.toThrow(/clos|retir/i)
    await expect(transport.connect(app)).rejects.toThrow(/clos|retir/i)
    const unadmitted = new ReadableStream<Uint8Array>()
    await expect(
      session.writePacked(unadmitted, draft, shards)
    ).rejects.toThrow(/clos|retir/i)
    expect(unadmitted.locked).toBe(false)
    expect(boundary.api.writePacked).toHaveBeenCalledTimes(1)
    expect(worker.terminate).not.toHaveBeenCalled()
    native.resolve({ success: true, objectId: 'known' })
    expect(await writing).toEqual({ success: true, objectId: 'known' })
    await closing
    expect(worker.terminate).toHaveBeenCalledTimes(1)
    await expect(session.describe!()).rejects.toThrow('disposed')
  })
  it('close waits the worker retirement acknowledgement and is idempotent', async () => {
    const drain = deferred<void>()
    boundary.api.retire.mockReturnValue(drain.promise)
    expect(transport.close).toBeTypeOf('function')
    const a = transport.close(),
      b = transport.close()
    expect(a).toBe(b)
    expect(worker.terminate).not.toHaveBeenCalled()
    drain.resolve()
    await a
    expect(worker.terminate).toHaveBeenCalledTimes(1)
  })
  it('close waits an admitted connect and forced abandonment can reject a stuck close without claiming completion', async () => {
    const connection = deferred<{ connectionId: string; approvalUrl: string }>()
    boundary.api.connect.mockReturnValue(connection.promise)
    const connecting = transport.connect(app)
    const observed = connecting.catch((e) => String(e.message))
    expect(transport.close).toBeTypeOf('function')
    const closing = transport.close().catch((e) => String(e.message))
    expect(worker.terminate).not.toHaveBeenCalled()
    transport.dispose()
    expect(await observed).toContain('unknown')
    expect(await closing).toContain('unknown')
    expect(worker.terminate).toHaveBeenCalledTimes(1)
    connection.resolve({
      connectionId: 'late',
      approvalUrl: 'https://late.invalid'
    })
  })
  it('rejects duplicate approval locally without losing the original flow', async () => {
    await transport.connect(app)
    const approval = deferred<void>()
    boundary.api.waitForApproval.mockReturnValue(approval.promise)
    const waiting = transport.waitForApproval()
    void waiting.catch(() => {})
    try {
      const duplicate = transport.waitForApproval()
      void duplicate.catch(() => {})
      // Check local rejection without leaving an unresolved duplicate test waiter.
      approval.resolve()
      await expect(duplicate).rejects.toThrow(/progress|waiting|approval|busy/i)
      expect(boundary.api.waitForApproval).toHaveBeenCalledTimes(1)
      await waiting
      await transport.register('phrase')
      expect(boundary.api.register).toHaveBeenCalledWith(
        'connection-A',
        'phrase'
      )
    } finally {
      approval.resolve()
      await waiting.catch(() => {})
    }
  })
  it('preserves connection when registration is out of order or another RPC is active', async () => {
    await transport.connect(app)
    await expect(transport.register('too early')).rejects.toThrow(
      /approval|order/i
    )
    const approval = deferred<void>()
    boundary.api.waitForApproval.mockReturnValue(approval.promise)
    const waiting = transport.waitForApproval()
    await expect(transport.register('during approval')).rejects.toThrow(
      /approval|busy|progress/i
    )
    approval.resolve()
    await waiting
    const descriptor = deferred<ReturnType<typeof binding>>()
    boundary.api.describe.mockReturnValue(descriptor.promise)
    const session = await transport.reconnect(new Uint8Array(32), app),
      reading = session.describe!()
    await expect(transport.register('during descriptor')).rejects.toThrow(
      /busy|progress/i
    )
    expect(boundary.api.register).not.toHaveBeenCalled()
    descriptor.resolve(binding('B'))
    await reading
    await transport.register('phrase')
    expect(boundary.api.register).toHaveBeenCalledWith('connection-A', 'phrase')
  })
  for (const method of ['approval', 'register'])
    it(`preserves connection on explicitly unadmitted ${method} RPC, not on attempted native failure`, async () => {
      await transport.connect(app)
      const rejection = Object.assign(new Error('opaque admission detail'), {
        name: 'SiaAdmissionRejected'
      })
      if (method === 'approval') {
        boundary.api.waitForApproval.mockRejectedValueOnce(rejection)
        await expect(transport.waitForApproval()).rejects.toThrow(
          'opaque admission detail'
        )
        await transport.waitForApproval()
      } else {
        await transport.waitForApproval()
        boundary.api.register.mockRejectedValueOnce(rejection)
        await expect(transport.register('phrase')).rejects.toThrow(
          'opaque admission detail'
        )
      }
      boundary.api.register.mockRejectedValueOnce(
        new Error('native attempted failure')
      )
      await expect(transport.register('phrase')).rejects.toThrow(
        'native attempted failure'
      )
      await expect(transport.register('again')).rejects.toThrow(/connection/)
    })
  it('waits original producer cancellation even after the RPC already rejected and retirement acknowledged', async () => {
    const session = await register(),
      cancelled = deferred<void>(),
      entered = deferred<void>()
    boundary.api.writePacked.mockRejectedValue(new Error('receiver rejected'))
    const cancel = vi.fn(() => {
      entered.resolve()
      return cancelled.promise
    })
    const stream = new ReadableStream<Uint8Array>(
      { cancel },
      { highWaterMark: 0 }
    )
    let observed = false
    const writing = session
      .writePacked(stream, draft, shards)
      .catch((error) => {
        observed = true
        return error.message
      })
    try {
      await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
      const closing = transport.close()
      await Promise.resolve()
      expect(observed).toBe(false)
      expect(worker.terminate).not.toHaveBeenCalled()
      cancelled.resolve()
      expect(await writing).toBe('receiver rejected')
      await closing
      expect(stream.locked).toBe(false)
    } finally {
      cancelled.resolve()
      await writing
    }
  })
  it('close waits deferred initialization and does not admit its later native stages', async () => {
    const gate = deferred<void>()
    boundary.api.initSia.mockReturnValue(gate.promise)
    const initializing = transport.initSia(),
      closing = transport.close()
    await expect(transport.generateRecoveryPhrase()).rejects.toThrow(
      /clos|retir/
    )
    expect(worker.terminate).not.toHaveBeenCalled()
    gate.resolve()
    await initializing
    await closing
    expect(boundary.api.generateRecoveryPhrase).not.toHaveBeenCalled()
    expect(worker.terminate).toHaveBeenCalledTimes(1)
  })
  it('failed retirement does not terminate with an outstanding reply; forced disposal remains unknown', async () => {
    const native = deferred<{ success: true; objectId: string }>()
    boundary.api.writePacked.mockReturnValue(native.promise)
    const session = await register(),
      writing = session
        .writePacked(new ReadableStream(), draft, shards)
        .catch((e) => e.message)
    boundary.api.retire.mockRejectedValue(
      new Error('retirement observation failed')
    )
    await expect(transport.close()).rejects.toThrow(
      'retirement observation failed'
    )
    expect(worker.terminate).not.toHaveBeenCalled()
    transport.dispose()
    expect(await writing).toContain('unknown')
    native.resolve({ success: true, objectId: 'possibly committed' })
  })
  it('sender cancellation rejection preserves the write error and releases the original reader', async () => {
    const session = await register()
    boundary.api.writePacked.mockRejectedValue(new Error('original RPC error'))
    const original = new ReadableStream<Uint8Array>(
      {
        async cancel() {
          throw new Error('producer cleanup rejection')
        }
      },
      { highWaterMark: 0 }
    )
    await expect(session.writePacked(original, draft, shards)).rejects.toThrow(
      'original RPC error'
    )
    expect(original.locked).toBe(false)
    await transport.connect(app)
  })
  it('waits for original producer cancellation after an early worker reply', async () => {
    let entered!: () => void
    let release!: () => void
    const cancelling = new Promise<void>((resolve) => {
      entered = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const original = new ReadableStream<Uint8Array>(
      {
        cancel() {
          entered()
          return gate
        }
      },
      { highWaterMark: 0 }
    )
    const outcome = {
      success: false,
      retryable: false,
      error: 'controlled rejection',
      acknowledgedObjectIds: []
    }
    boundary.api.writePacked.mockResolvedValue(outcome)
    boundary.api.retire.mockResolvedValue(undefined)
    transport = new BrowserSiaTransport(
      'https://indexd.example.invalid',
      worker as unknown as Worker
    )
    const session = await register()
    const write = session.writePacked(original, draft, {
      dataShards: 1,
      parityShards: 1
    })
    let closing: Promise<void> | undefined
    try {
      await Promise.race([
        cancelling,
        write.then(() => {
          throw new Error('RPC completed without producer cancellation')
        })
      ])
      closing = transport.close()
      expect(original.locked).toBe(true)
      expect(worker.terminate).not.toHaveBeenCalled()
    } finally {
      release()
    }
    await expect(write).resolves.toEqual(outcome)
    await closing
    expect(original.locked).toBe(false)
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('posts write options a worker can clone, and hands its measurement to the call', async () => {
    const workerSpan: Span = {
      name: STAGE.commit,
      trace: 'file-id',
      thread: 'worker',
      startedAt: 1,
      endedAt: 9,
      bytes: 4,
      sentBytes: 0,
      waitOnProducerMs: 0,
      waitOnConsumerMs: 0,
      labels: {}
    }
    boundary.api.writePacked.mockImplementation(async () => {
      // The worker posts what it measured before its answer settles, on the
      // channel the transport is already listening to for this call.
      const posting = worker.addEventListener.mock.calls.at(-1)![1] as (event: {
        data: unknown
      }) => void
      posting({ data: { sozosSpans: [workerSpan], sozosTrace: 'file-id' } })
      return { success: true, objectId: 'acknowledged' }
    })
    const session = await register()
    const onSpans = vi.fn()
    await session.writePacked(new ReadableStream(), draft, {
      dataShards: 1,
      parityShards: 1,
      trace: 'file-id',
      // A meter carries functions. The type leaves it out of what travels, and the
      // transport drops it even when a caller hands one over anyway.
      meter: { begin: () => ({ end() {} }) },
      onSpans
    } as never)

    // A meter carries functions, so posting one would fail structured clone and
    // the write would come back unknown. The trace is the only thing that travels.
    const posted = boundary.api.writePacked.mock.calls.at(-1)!
    // The stream is transferred, the options are cloned.
    expect(() => structuredClone(posted[3])).not.toThrow()
    expect((posted[3] as Record<string, unknown>).trace).toBe('file-id')
    expect('meter' in (posted[3] as Record<string, unknown>)).toBe(false)
    expect('onSpans' in (posted[3] as Record<string, unknown>)).toBe(false)

    // What the worker measured reaches the caller through the call it belongs to.
    expect(onSpans).toHaveBeenCalledWith([workerSpan])
  })

  it.each([false, true])(
    'keeps write acknowledgement when source cleanup fails; native cleanup also fails: %s',
    async (nativeFails) => {
      const failure = new Error('controlled producer cleanup')
      const nativeFailure = new Error('controlled native cleanup')
      const cancel = vi.fn(() => Promise.reject(failure))
      boundary.api.writePacked.mockResolvedValue({
        success: true,
        objectId: 'acknowledged'
      })
      if (nativeFails) boundary.api.retire.mockRejectedValue(nativeFailure)
      else boundary.api.retire.mockResolvedValue(undefined)
      const session = await register()
      await expect(
        session.writePacked(new ReadableStream({ cancel }), draft, {
          dataShards: 1,
          parityShards: 1
        })
      ).resolves.toEqual({ success: true, objectId: 'acknowledged' })
      expect(cancel).toHaveBeenCalledOnce()
      await expect(transport.close()).rejects.toMatchObject({
        name: 'AggregateError',
        errors: nativeFails ? [nativeFailure, failure] : [failure]
      })
    }
  )

  it('preserves a worker failure when original-source cleanup also rejects', async () => {
    const rpcFailure = new Error('controlled worker failure')
    const cleanupFailure = new Error('controlled cancellation failure')
    boundary.api.writePacked.mockRejectedValue(rpcFailure)
    boundary.api.retire.mockResolvedValue(undefined)
    const session = await register()
    await expect(
      session.writePacked(
        new ReadableStream({
          cancel: () => Promise.reject(cleanupFailure)
        }),
        draft,
        { dataShards: 1, parityShards: 1 }
      )
    ).rejects.toBe(rpcFailure)
    await expect(transport.close()).rejects.toMatchObject({
      name: 'AggregateError',
      errors: [cleanupFailure]
    })
    expect(boundary.api.writePacked).toHaveBeenCalledOnce()
  })

  it('settles forced disposal as unknown without claiming a blocked producer drained', async () => {
    let entered!: () => void
    let release!: () => void
    const cancelling = new Promise<void>((resolve) => {
      entered = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const original = new ReadableStream<Uint8Array>(
      {
        cancel() {
          entered()
          return gate
        }
      },
      { highWaterMark: 0 }
    )
    boundary.api.writePacked.mockResolvedValue({
      success: true,
      objectId: 'observed-native-ack'
    })
    const session = await register()
    const observed = session
      .writePacked(original, draft, {
        dataShards: 1,
        parityShards: 1
      })
      .then(
        () => 'unexpected success',
        (error: Error) => error.message
      )
    try {
      await Promise.race([
        cancelling,
        observed.then(() => {
          throw new Error('Source cleanup was not retained')
        })
      ])
      transport.dispose()
      expect(await observed).toContain('unknown')
      expect(original.locked).toBe(true)
    } finally {
      release()
    }
    await vi.waitFor(() => expect(original.locked).toBe(false))
  })

  it('reports initialization failure without claiming a connection', async () => {
    boundary.api.initSia.mockRejectedValue(new Error('wasm failed'))
    await expect(transport.initSia()).rejects.toThrow(
      'Failed to initialize Sia SDK'
    )
  })

  /**
   * The panel says the same sentence whatever the reason was, so the reason has to
   * reach the report or it reaches nobody: this is the shape of the failure that
   * hid a blocked `wasm-unsafe-eval` behind "Preparation failed".
   */
  it('records why initialization failed, not only that it did', async () => {
    const logs = createLogRecorder()
    configureSync({
      sinks: { recorder: logs.sink },
      loggers: [
        { category: ['logtape', 'meta'], sinks: [] },
        { category: ['sozos'], lowestLevel: 'debug', sinks: ['recorder'] }
      ]
    })
    try {
      boundary.api.initSia.mockRejectedValue(
        new Error('wasm failed to compile')
      )
      await expect(transport.initSia()).rejects.toThrow(
        'Failed to initialize Sia SDK'
      )

      logs.assertLogged({
        category: 'sozos.sia.worker',
        level: 'warning',
        message: /wasm failed to compile/
      })
      expect(logs.records).toHaveLength(1)
    } finally {
      resetSync()
    }
  })
  it('measures the hand-off onto the run’s own recorder, on the page track', async () => {
    const profile = createProfile({ log: false })
    transport.dispose()
    transport = new BrowserSiaTransport(
      'https://indexd.example.invalid',
      worker as unknown as Worker,
      () => profile
    )
    boundary.api.writePacked.mockImplementation(
      async (_id: string, data: ReadableStream<Uint8Array>) => {
        // The receiver pulls the stream, which is what makes a hand-off happen.
        const reader = data.getReader()
        for (;;) {
          // oxlint-disable-next-line no-await-in-loop -- a stream hands out bytes in order
          const part = await reader.read()
          if (part.done) break
        }
        return { success: true as const, objectId: 'acknowledged' }
      }
    )
    const session = await register()
    await session.writePacked(
      new ReadableStream<Uint8Array>({
        start(c) {
          // Slow enough that the stream is worth stating: below a tenth of a
          // second of waiting the report keeps nothing.
          setTimeout(() => {
            c.enqueue(new Uint8Array(4))
            c.close()
          }, 120)
        }
      }),
      draft,
      { dataShards: 1, parityShards: 1, trace: 'file-id' } as never
    )
    const handoffs = profile
      .spans()
      .filter((span) => span.name === STAGE.slabHandoff)
    // A hand-off happens on this side, so the run that asked for the measurement
    // is the recorder that keeps it, and the track is the page's. The bytes are
    // the file's elsewhere, so the span states the wait and nothing it would double.
    expect(handoffs.map((span) => [span.bytes, span.thread])).toEqual([
      [0, 'main']
    ])
  })

  it('hands over what a failed write measured before the failure reaches the caller', async () => {
    const workerSpan: Span = {
      name: STAGE.commit,
      trace: 'file-id',
      thread: 'worker',
      startedAt: 1,
      endedAt: 9,
      bytes: 4,
      sentBytes: 0,
      waitOnProducerMs: 0,
      waitOnConsumerMs: 0,
      labels: {}
    }
    boundary.api.writePacked.mockImplementation(async () => {
      const posting = worker.addEventListener.mock.calls.at(-1)![1] as (event: {
        data: unknown
      }) => void
      posting({ data: { sozosSpans: [workerSpan], sozosTrace: 'file-id' } })
      throw new Error('the block was refused')
    })
    const session = await register()
    const onSpans = vi.fn()
    await expect(
      session.writePacked(new ReadableStream(), draft, {
        dataShards: 1,
        parityShards: 1,
        trace: 'file-id',
        onSpans
      } as never)
    ).rejects.toThrow('the block was refused')
    // One call, one channel: the measurement arrives before the failure does.
    expect(onSpans).toHaveBeenCalledWith([workerSpan])
  })
})
// A contract check that this facade still satisfies the worker's own API shape.
const facadeContract: Pick<WorkerApi, 'register'> = {
  register: async () => ({
    id: 'opaque-session-id',
    capabilities: {
      writePacked: true,
      writeGroup: true,
      inspectExisting: true,
      deleteObject: true,
      account: true
    }
  })
}
void facadeContract
