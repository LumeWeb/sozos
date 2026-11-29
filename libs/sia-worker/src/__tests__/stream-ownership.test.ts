import { expect, it, vi } from 'vitest'
import { createWorkerApi } from './test-utils/controlled-factory'
import { createSiaPackedWriter } from '../binding'
import type { SiaPackedWriter, PackedMetadataDraft } from '@sozos/contracts'
const app = {
  id: new Uint8Array(32),
  name: 'test',
  description: 'test',
  serviceUrl: 'https://example.invalid'
}
const draft: PackedMetadataDraft = {
  id: 'reviewed',
  name: 'a',
  type: 'text/plain',
  size: 1 as never,
  directory: '',
  createdAt: 1,
  updatedAt: 1
}
const shards = { dataShards: 1, parityShards: 1 }
function gate() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}
function runtime(writer: SiaPackedWriter) {
  return createWorkerApi({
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
}
async function install(api: ReturnType<typeof runtime>) {
  const { id } = await api.reconnect(
    'https://example.invalid',
    app,
    new Uint8Array(32)
  )
  return id
}
for (const reason of ['unknown', 'retired', 'busy'] as const)
  it(`settles incoming ${reason} stream ownership and includes deferred rejected cleanup in retirement`, async () => {
    const pin = gate(),
      started = gate(),
      cancelGate = gate()
    const write = vi.fn(async (data: ReadableStream<Uint8Array>) => {
      await new Response(data).arrayBuffer()
      started.resolve()
      await pin.promise
      return { success: true as const, objectId: 'a' }
    })
    const api = runtime({ writePacked: write })
    const id = await install(api)
    let active: Promise<unknown> | undefined
    if (reason === 'busy') {
      active = api.writePacked(id, new Blob(['a']).stream(), draft, shards)
      await started.promise
    }
    if (reason === 'retired') await api.retire()
    const cancel = vi.fn(() => cancelGate.promise),
      pull = vi.fn()
    const stream = new ReadableStream<Uint8Array>(
      { pull, cancel },
      { highWaterMark: 0 }
    )
    let rejected = false
    const result = api
      .writePacked(reason === 'unknown' ? 'foreign' : id, stream, draft, shards)
      .catch((e) => {
        rejected = true
        return String(e.message)
      })
    try {
      await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
      expect(pull).not.toHaveBeenCalled()
      expect(rejected).toBe(false)
      pin.resolve()
      await active
      let retired = false
      const retirement = api.retire().then(() => {
        retired = true
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(retired).toBe(false)
      cancelGate.resolve()
      expect(await result).toMatch(REFUSAL[reason])
      await retirement
      expect(write).toHaveBeenCalledTimes(reason === 'busy' ? 1 : 0)
    } finally {
      pin.resolve()
      cancelGate.resolve()
      await Promise.allSettled([result, ...(active ? [active] : [])])
    }
  })
const REFUSAL = {
  busy: /already in progress/,
  retired: /retir/,
  unknown: /session/
} as const

it('preserves admission rejection when receiver cancellation rejects and does not poison later admission', async () => {
  const write = vi.fn(async () => ({ success: true as const, objectId: 'a' }))
  const api = runtime({ writePacked: write })
  const id = await install(api)
  const cancel = vi.fn(async () => {
    throw new Error('cleanup failed')
  })
  await expect(
    api.writePacked(
      'foreign',
      new ReadableStream({ cancel }, { highWaterMark: 0 }),
      draft,
      shards
    )
  ).rejects.toThrow('session')
  expect(cancel).toHaveBeenCalledOnce()
  expect(write).not.toHaveBeenCalled()
  expect(
    (await api.writePacked(id, new Blob(['a']).stream(), draft, shards)).success
  ).toBe(true)
})
for (const mode of ['binding', 'early-result'])
  it(`settles a stream when ${mode} returns before PackedWriter consumption`, async () => {
    let changed = false
    const upload = vi.fn()
    const session = await createSiaPackedWriter(
      {
        account: async () => ({
          accountKey: changed ? 'changed' : 'account',
          app: { id: '00'.repeat(32) }
        }),
        appKey: () => ({ publicKey: () => 'public' }),
        uploadPacked: upload,
        updateObjectMetadata: vi.fn(),
        pinObject: vi.fn()
      },
      'https://example.invalid',
      app
    )
    const api = runtime(session),
      id = await install(api)
    changed = mode === 'binding'
    const cancel = vi.fn(async () => {}),
      stream = new ReadableStream<Uint8Array>({ cancel }, { highWaterMark: 0 })
    if (changed)
      await expect(api.writePacked(id, stream, draft, shards)).rejects.toThrow(
        'changed'
      )
    else
      expect(
        await api.writePacked(
          id,
          stream,
          { ...draft, size: 0 as never },
          shards
        )
      ).toMatchObject({ success: false, retryable: false })
    expect(cancel).toHaveBeenCalledOnce()
    expect(upload).not.toHaveBeenCalled()
  })
