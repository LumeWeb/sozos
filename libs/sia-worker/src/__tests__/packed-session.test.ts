import { expect, it, vi } from 'vitest'
import { PhraseValidation } from '@lumeweb/sia-app-access'
import { createPackedAccessSession } from '../packed-session'
import { createWorkerApi } from '../runtime'
import { draft } from './test-utils/metadata'

it('drains native pins and frees retained children before freeing their SDK', async () => {
  const events: string[] = []
  let entered!: () => void
  let release!: () => void
  const pinning = new Promise<void>((resolve) => {
    entered = resolve
  })
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const object = {
    id: () => 'owned-object',
    updateMetadata() {},
    free: () => {
      events.push('object-free')
    }
  }
  const uploadFree = vi.fn()
  const owner = createPackedAccessSession({
    value: {
      uploadPacked: () => ({
        add: async (data: ReadableStream<Uint8Array>) =>
          (await new Response(data).arrayBuffer()).byteLength,
        finalize: async () => [object],
        free: uploadFree
      }),
      updateObjectMetadata: async () => {},
      pinObject: async () => {
        entered()
        await gate
        events.push('pin-ack')
      }
    },
    exportAppKey: () => new Uint8Array(32).fill(7),
    dispose: () => {
      events.push('sdk-free')
    }
  })
  const api = createWorkerApi({
    initialize: async () => {},
    adapter: {
      generateRecoveryPhrase: async () => 'controlled',
      validateRecoveryPhrase: async () => PhraseValidation.Valid,
      begin: async () => {
        throw new Error('No interactive access in this test')
      },
      reconnect: async () => owner
    }
  })
  const sessionId = (
    await api.reconnect(
      'https://indexer.example.invalid',
      {
        id: new Uint8Array(32),
        name: 'Controlled',
        description: 'Native port',
        serviceUrl: 'https://app.example.invalid'
      },
      new Uint8Array(32)
    )
  ).id
  const write = api.writePacked(
    sessionId,
    new ReadableStream({
      start(c) {
        c.enqueue(Uint8Array.of(7))
        c.close()
      }
    }),
    draft,
    { dataShards: 1, parityShards: 1 }
  )
  await pinning
  const closing = api.retire()
  try {
    expect(events).toEqual([])
  } finally {
    release()
  }
  await expect(write).resolves.toMatchObject({
    success: true,
    objectId: 'owned-object',
    contentHash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/)
  })
  await closing
  await api.retire()
  expect(events).toEqual(['pin-ack', 'object-free', 'sdk-free'])
  expect(uploadFree).not.toHaveBeenCalled()
})

it.each([false, true])(
  'retains child cleanup errors when SDK cleanup also fails: %s',
  async (failSdk) => {
    const sdkFailure = new Error('controlled SDK cleanup')
    const dispose = vi.fn(() => {
      if (failSdk) throw sdkFailure
    })
    const childFailure = new Error('controlled child cleanup')
    const owner = createPackedAccessSession({
      value: {
        uploadPacked: () => ({
          add: async (data: ReadableStream<Uint8Array>) =>
            (await new Response(data).arrayBuffer()).byteLength,
          finalize: async () => [
            {
              id: () => 'object',
              updateMetadata() {},
              free() {
                throw childFailure
              }
            }
          ]
        }),
        updateObjectMetadata: async () => {},
        pinObject: async () => {}
      },
      exportAppKey: () => new Uint8Array(32),
      dispose
    })
    await owner.value.writePacked(
      new ReadableStream({
        start(c) {
          c.enqueue(Uint8Array.of(7))
          c.close()
        }
      }),
      draft,
      { dataShards: 1, parityShards: 1 }
    )
    if (failSdk) {
      let failure: unknown
      try {
        owner.dispose()
      } catch (error) {
        failure = error
      }
      expect(failure).toBeInstanceOf(AggregateError)
      const errors = (failure as AggregateError).errors
      expect(errors).toHaveLength(2)
      expect((errors[0] as AggregateError).errors).toEqual([childFailure])
      expect(errors[1]).toBe(sdkFailure)
    } else {
      expect(() => owner.dispose()).toThrow('Native child cleanup failed')
    }
    expect(dispose).toHaveBeenCalledOnce()
    owner.dispose()
    expect(dispose).toHaveBeenCalledOnce()
  }
)
