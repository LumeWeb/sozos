import { expect, it } from 'vitest'
import {
  createWorkerApi,
  type WorkerBuilder
} from './test-utils/controlled-factory'
import { createSiaPackedWriter } from '../binding'
import type { PackedMetadataDraft } from '@sozos/contracts'
import type { AppMetadata } from '@sozos/contracts'

import type { WorkerApi as Addressed } from '..'
const app = (n: number): AppMetadata => ({
  id: new Uint8Array(32).fill(n),
  name: `app-${n}`,
  description: 'controlled',
  serviceUrl: 'https://app.invalid'
})
const draft: PackedMetadataDraft = {
  id: 'reviewed',
  name: 'a.bin',
  type: 'application/octet-stream',
  directory: '/Folder',
  size: 2 as never,
  createdAt: 1,
  updatedAt: 2
}
const shards = { dataShards: 1, parityShards: 1 }
const bytes = (a: number, b: number) => new Blob([Uint8Array.of(a, b)]).stream()
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}
function fixture() {
  const stored: {
    account: string
    bytes: number[]
    metadata: Record<string, unknown>
  }[] = []
  const state = {
    failAdd: false,
    pin: undefined as undefined | ReturnType<typeof deferred>,
    entered: undefined as undefined | ReturnType<typeof deferred>
  }
  const make = () =>
    createWorkerApi({
      initialize: async () => {},
      generateRecoveryPhrase: () => 'fixture',
      builder(endpoint, requested): WorkerBuilder {
        const selected = structuredClone(requested)
        async function session(account: string) {
          let payload: number[] = [],
            metadata: Record<string, unknown> = {}
          const object = {
            id: () => `${account}-object`,
            updateMetadata(data: Uint8Array) {
              metadata = JSON.parse(new TextDecoder().decode(data))
            }
          }
          return createSiaPackedWriter(
            {
              account: async () => ({
                accountKey: account,
                maxPinnedData: 0n,
                pinnedData: 0n,
                remainingStorage: 0n,
                app: {
                  id:
                    account === 'bad-account'
                      ? 'wrong'
                      : Array.from(selected.id, (b) =>
                          b.toString(16).padStart(2, '0')
                        ).join('')
                }
              }),
              appKey: () => ({ publicKey: () => `${account}-credential` }),
              uploadPacked: () => ({
                async add(data) {
                  if (state.failAdd) throw new Error('uncertain add')
                  payload = [
                    ...new Uint8Array(await new Response(data).arrayBuffer())
                  ]
                  return payload.length
                },
                async finalize() {
                  return [object]
                }
              }),
              updateObjectMetadata: async () => {},
              async pinObject() {
                state.entered?.resolve()
                await state.pin?.promise
                stored.push({ account, bytes: payload, metadata })
              }
            },
            endpoint,
            selected
          )
        }
        return {
          async requestConnection() {
            if (selected.name === 'bad-connect') throw new Error('denied')
          },
          responseUrl: () => `https://approval.invalid/${selected.name}`,
          waitForApproval: async () => {},
          matchesExistingAppKey: async (phrase) => phrase === 'existing',
          register: session,
          reconnect: async (key) => session(`key-${key[0]}`)
        }
      }
    })
  return { api: make(), make, stored, state }
}
async function install(api: Addressed, phrase = 'A', n = 1) {
  const connection = await api.connect(
    `https://deployment-${n}.invalid`,
    app(n)
  )
  expect(structuredClone(connection)).toEqual({
    connectionId: expect.any(String),
    approvalUrl: `https://approval.invalid/app-${n}`
  })
  await api.waitForApproval(connection.connectionId)
  const { id, capabilities } = await api.register(
    connection.connectionId,
    phrase
  )
  expect(typeof id).toBe('string')
  // This fixture's writer takes bytes, answers its account's usage, and has no
  // inventory and no deletion.
  expect(capabilities).toEqual({
    writePacked: true,
    writeGroup: true,
    inspectExisting: false,
    deleteObject: false,
    account: true
  })
  return { id, connection }
}
it('retains independently addressed accounts/apps and routes bytes/metadata to their native SDK owners', async () => {
  const f = fixture()
  const a = await install(f.api)
  const b = (
    await f.api.reconnect(
      'https://deployment-2.invalid',
      app(2),
      new Uint8Array(32).fill(2)
    )
  ).id
  expect(b).not.toBe(a.id)
  expect(await f.api.describe(a.id)).toMatchObject({
    principal: 'A',
    namespace: '01'.repeat(32),
    deployment: 'https://deployment-1.invalid'
  })
  expect(await f.api.describe(b)).toMatchObject({
    principal: 'key-2',
    namespace: '02'.repeat(32),
    deployment: 'https://deployment-2.invalid'
  })
  expect(
    await f.api.writePacked(a.id, bytes(1, 2), draft, shards)
  ).toMatchObject({
    success: true,
    objectId: 'A-object',
    contentHash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/)
  })
  expect(
    await f.api.writePacked(
      b,
      bytes(3, 4),
      { ...draft, id: 'B-reviewed', name: 'b.bin' },
      shards
    )
  ).toMatchObject({
    success: true,
    objectId: 'key-2-object',
    contentHash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/)
  })
  expect(f.stored).toMatchObject([
    {
      account: 'A',
      bytes: [1, 2],
      metadata: { id: 'reviewed', name: 'a.bin', directory: '/Folder' }
    },
    {
      account: 'key-2',
      bytes: [3, 4],
      metadata: { id: 'B-reviewed', name: 'b.bin', directory: '/Folder' }
    }
  ])
})
for (const failure of ['connect', 'account'])
  it(`failed second ${failure} does not invalidate the first installed session`, async () => {
    const f = fixture()
    const a = await install(f.api)
    if (failure === 'connect')
      await expect(
        f.api.connect('https://bad.invalid', { ...app(2), name: 'bad-connect' })
      ).rejects.toThrow('access')
    else {
      const c = await f.api.connect('https://bad.invalid', app(2))
      await expect(
        f.api.register(c.connectionId, 'bad-account')
      ).rejects.toThrow('unknown')
    }
    expect((await f.api.describe(a.id)).principal).toBe('A')
    expect(
      (await f.api.writePacked(a.id, bytes(1, 2), draft, shards)).success
    ).toBe(true)
  })
it('keeps two pending connection handles independent and consumes each registration address once', async () => {
  const f = fixture()
  const a = await f.api.connect('https://one.invalid', app(1)),
    b = await f.api.connect('https://two.invalid', app(2))
  const { id: aid } = await f.api.register(a.connectionId, 'A'),
    { id: bid } = await f.api.register(b.connectionId, 'B')
  expect((await f.api.describe(aid)).principal).toBe('A')
  expect((await f.api.describe(bid)).principal).toBe('B')
  await expect(f.api.register(a.connectionId, 'again')).rejects.toThrow(
    /connection/i
  )
  await expect(f.api.waitForApproval(b.connectionId)).rejects.toThrow(
    /connection/i
  )
})
it('rejects unknown, wrong-kind, stale, and cross-job/worker addresses instead of selecting the latest native session', async () => {
  const f = fixture(),
    other = f.make()
  const a = await install(f.api),
    b = await install(other, 'B', 2)
  for (const id of ['unknown', a.connection.connectionId, b.id]) {
    // oxlint-disable-next-line no-await-in-loop
    await expect(f.api.describe(id)).rejects.toThrow(/session/i)
  }
  await expect(other.describe(a.id)).rejects.toThrow(/session/i)
  await expect(f.api.waitForApproval(a.id)).rejects.toThrow(/connection/i)
  await expect(
    f.api.writePacked(b.id, bytes(1, 2), draft, shards)
  ).rejects.toThrow(/session/i)
  expect(f.stored).toEqual([])
})
it('fixes existing-only intent before approval and allows only pre-dispatch phrase correction', async () => {
  const f = fixture()
  const c = await f.api.connect('https://one.invalid', app(1), {
    existingOnly: true
  })
  await expect(
    f.api.register(c.connectionId, 'new', { existingOnly: true })
  ).rejects.toThrow('existing')
  const { id } = await f.api.register(c.connectionId, 'existing', {
    existingOnly: true
  })
  expect((await f.api.describe(id)).principal).toBe('existing')
  await expect(f.api.register(c.connectionId, 'existing')).rejects.toThrow(
    /connection/i
  )
  const d = await f.api.connect('https://one.invalid', app(1))
  await expect(
    f.api.register(d.connectionId, 'existing', { existingOnly: true })
  ).rejects.toThrow('intent')
})
it('answers a describe during a write and retires only after that write lands', async () => {
  const f = fixture()
  const a = await install(f.api)
  f.state.pin = deferred()
  f.state.entered = deferred()
  const writing = f.api.writePacked(a.id, bytes(1, 2), draft, shards)
  await f.state.entered.promise
  const observed = await f.api.describe(a.id)
  expect(observed).toBeDefined()
  expect(f.api.retire).toBeTypeOf('function')
  let closed = false
  const closing = f.api.retire().then(() => {
    closed = true
  })
  await expect(f.api.describe(a.id)).rejects.toThrow(/retir/i)
  await expect(f.api.generateRecoveryPhrase()).rejects.toThrow(/retir/i)
  await Promise.resolve()
  expect(closed).toBe(false)
  f.state.pin.resolve()
  expect((await writing).success).toBe(true)
  await closing
  await expect(
    f.api.writePacked(a.id, bytes(3, 4), draft, shards)
  ).rejects.toThrow(/retir/i)
})
it('retirement waits source cancellation settlement and does not turn an uncertain native failure into retryable/no-effect evidence', async () => {
  const f = fixture()
  const a = await install(f.api)
  f.state.failAdd = true
  const cancel = deferred(),
    entered = deferred()
  const stream = new ReadableStream<Uint8Array>(
    {
      cancel() {
        entered.resolve()
        return cancel.promise
      }
    },
    { highWaterMark: 0 }
  )
  const writing = f.api.writePacked(a.id, stream, draft, shards)
  await entered.promise
  expect(f.api.retire).toBeTypeOf('function')
  let retired = false
  const closing = f.api.retire().then(() => {
    retired = true
  })
  await Promise.resolve()
  expect(retired).toBe(false)
  expect(stream.locked).toBe(true)
  cancel.resolve()
  expect(await writing).toMatchObject({
    success: false,
    retryable: false,
    error: 'uncertain add'
  })
  await closing
  expect(stream.locked).toBe(false)
})
