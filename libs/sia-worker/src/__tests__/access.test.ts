import { expect, it, vi } from 'vitest'
import {
  PhraseValidation,
  type AccessConnection,
  type AccessSession,
  type SiaAccessAdapter
} from '@lumeweb/sia-app-access'
import type { SiaPackedWriter } from '@sozos/contracts'
import { createWorkerApi } from '../runtime'
import { draft } from './test-utils/metadata'
import type { RegistrationOptions } from '..'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
const app = {
  id: new Uint8Array(32).fill(1),
  name: 'Controlled access',
  description: 'Worker integration',
  serviceUrl: 'https://app.example.invalid'
}
const options = { dataShards: 1, parityShards: 1 }
const empty = () =>
  new ReadableStream<Uint8Array>({
    start(c) {
      c.close()
    }
  })

function fixture() {
  const approval = deferred()
  const disposed = vi.fn()
  const writer: SiaPackedWriter = {
    writePacked: vi.fn<SiaPackedWriter['writePacked']>(async (data) => {
      await new Response(data).arrayBuffer()
      return { success: true, objectId: 'controlled-object' }
    })
  }
  const session: AccessSession<SiaPackedWriter> = {
    value: writer,
    exportAppKey: () => new Uint8Array(32).fill(7),
    dispose: disposed
  }
  const connection: AccessConnection<SiaPackedWriter> = {
    approvalUrl: 'https://approval.example.invalid/',
    waitForApproval: vi.fn(() => approval.promise),
    matchesExistingAppKey: vi.fn(async () => true),
    register: vi.fn(async () => session),
    dispose: vi.fn()
  }
  const adapter: SiaAccessAdapter<SiaPackedWriter> = {
    begin: vi.fn(async () => connection),
    generateRecoveryPhrase: async () => 'controlled phrase',
    validateRecoveryPhrase: vi.fn(async () => PhraseValidation.Valid),
    reconnect: vi.fn(async () => session)
  }
  const raw = createWorkerApi({ initialize: async () => {}, adapter })
  // This fixture only remembers addresses; authorization/admission are the real runtime's.
  let connectionId = 'not-connected'
  let sessionId = 'not-registered'
  const api = {
    async connect(
      endpoint: string,
      selected: typeof app,
      registration?: RegistrationOptions
    ) {
      const result = await raw.connect(endpoint, selected, registration)
      connectionId = result.connectionId
      return result.approvalUrl
    },
    waitForApproval: () => raw.waitForApproval(connectionId),
    async register(phrase: string, registration?: RegistrationOptions) {
      sessionId = (await raw.register(connectionId, phrase, registration)).id
    },
    async reconnect(endpoint: string, selected: typeof app, key: Uint8Array) {
      sessionId = (await raw.reconnect(endpoint, selected, key)).id
    },
    writePacked: (...args: Parameters<SiaPackedWriter['writePacked']>) =>
      raw.writePacked(sessionId, ...args),
    close: () => raw.retire()
  }
  async function ready(existingOnly = false) {
    await api.connect('https://indexer.example.invalid', app, { existingOnly })
    approval.resolve()
    await api.waitForApproval()
    await api.register('controlled phrase', { existingOnly })
  }
  return {
    api,
    raw,
    adapter,
    approval,
    connection,
    disposed,
    writer,
    session,
    ready
  }
}

it('publishes approval before waiting and denies writes until registration', async () => {
  const f = fixture()
  const cancel = vi.fn()
  expect(await f.api.connect('https://indexer.example.invalid', app)).toBe(
    'https://approval.example.invalid/'
  )
  expect(f.connection.waitForApproval).toHaveBeenCalledOnce()
  await expect(
    f.api.writePacked(new ReadableStream({ cancel }), draft, options)
  ).rejects.toThrow('session')
  expect(cancel).toHaveBeenCalledOnce()
  const waiting = f.api.waitForApproval()
  await expect(f.api.register('controlled phrase')).rejects.toThrow(
    'already in progress'
  )
  f.approval.resolve()
  await waiting
  await f.api.register('controlled phrase')
  expect(f.writer.writePacked).not.toHaveBeenCalled()
  await f.api.close()
})

it('keeps an existing-only connection correctable without registering a mismatched phrase', async () => {
  const f = fixture()
  vi.mocked(f.connection.matchesExistingAppKey).mockResolvedValueOnce(false)
  await f.api.connect('https://indexer.example.invalid', app, {
    existingOnly: true
  })
  f.approval.resolve()
  await f.api.waitForApproval()
  await expect(
    f.api.register('wrong phrase', { existingOnly: true })
  ).rejects.toThrow('existing authorized destination account')
  expect(f.connection.register).not.toHaveBeenCalled()
  vi.mocked(f.connection.matchesExistingAppKey).mockResolvedValueOnce(false)
  await expect(
    f.api.register('another wrong phrase', { existingOnly: false })
  ).rejects.toThrow('existing authorized destination account')
  expect(f.connection.register).not.toHaveBeenCalled()
  await f.api.register('corrected phrase', { existingOnly: true })
  expect(f.connection.register).toHaveBeenCalledExactlyOnceWith(
    'corrected phrase'
  )
  expect(f.adapter.begin).toHaveBeenCalledOnce()
  await f.api.close()
})

it('preserves unfinished authorization while installing another independently addressed session', async () => {
  const f = fixture()
  const secondDisposed = vi.fn()
  const secondWrite = vi.fn<SiaPackedWriter['writePacked']>(async (data) => {
    await new Response(data).arrayBuffer()
    return { success: true, objectId: 'second' }
  })
  vi.mocked(f.adapter.reconnect).mockResolvedValue({
    value: { writePacked: secondWrite },
    exportAppKey: () => new Uint8Array(32).fill(8),
    dispose: secondDisposed
  })
  await f.api.connect('https://indexer.example.invalid', app)
  const second = (
    await f.raw.reconnect(
      'https://other.example.invalid',
      app,
      new Uint8Array(32)
    )
  ).id
  expect(f.disposed).not.toHaveBeenCalled()
  expect(secondDisposed).not.toHaveBeenCalled()
  f.approval.resolve()
  await f.api.waitForApproval()
  await f.api.register('original phrase')
  expect(f.connection.register).toHaveBeenCalledExactlyOnceWith(
    'original phrase'
  )
  await expect(
    f.raw.writePacked(second, empty(), draft, options)
  ).resolves.toEqual({ success: true, objectId: 'second' })
  expect(secondWrite).toHaveBeenCalledOnce()
  expect(f.writer.writePacked).not.toHaveBeenCalled()
  await f.api.close()
  expect(f.disposed).toHaveBeenCalledOnce()
  expect(secondDisposed).toHaveBeenCalledOnce()
})

it('validates phrases without consuming an approved connection', async () => {
  const f = fixture()
  vi.mocked(f.adapter.validateRecoveryPhrase).mockResolvedValueOnce(
    PhraseValidation.Invalid
  )
  await f.api.connect('https://indexer.example.invalid', app)
  f.approval.resolve()
  await f.api.waitForApproval()
  await expect(f.api.register('invalid')).rejects.toThrow(
    'Invalid recovery phrase'
  )
  expect(f.connection.register).not.toHaveBeenCalled()
  await f.api.register('corrected')
  expect(f.connection.register).toHaveBeenCalledExactlyOnceWith('corrected')
  await f.api.close()
})

it('refuses changing create approval into an existing-only registration', async () => {
  const f = fixture()
  await f.api.connect('https://indexer.example.invalid', app)
  f.approval.resolve()
  await f.api.waitForApproval()
  await expect(
    f.api.register('phrase', { existingOnly: true })
  ).rejects.toThrow('intent')
  expect(f.connection.register).not.toHaveBeenCalled()
  await f.api.close()
})

it('does not replay a failed native registration on the consumed connection', async () => {
  const f = fixture()
  vi.mocked(f.connection.register).mockRejectedValue(
    new Error('controlled lost reply')
  )
  await f.api.connect('https://indexer.example.invalid', app)
  f.approval.resolve()
  await f.api.waitForApproval()
  await expect(f.api.register('phrase')).rejects.toThrow('unknown')
  await expect(f.api.register('phrase')).rejects.toThrow()
  expect(f.connection.register).toHaveBeenCalledOnce()
  await f.api.close()
})

it('retains the session through an admitted write while close denies new streams', async () => {
  const f = fixture()
  const entered = deferred()
  const finish = deferred()
  vi.mocked(f.writer.writePacked).mockImplementation(async (data) => {
    await new Response(data).arrayBuffer()
    entered.resolve()
    await finish.promise
    return { success: true, objectId: 'known-object' }
  })
  await f.ready()
  const write = f.api.writePacked(empty(), draft, options)
  await entered.promise
  const closing = f.api.close()
  expect(f.disposed).not.toHaveBeenCalled()
  const cancel = vi.fn()
  await expect(
    f.api.writePacked(new ReadableStream({ cancel }), draft, options)
  ).rejects.toThrow('closed')
  expect(cancel).toHaveBeenCalledOnce()
  finish.resolve()
  await expect(write).resolves.toEqual({
    success: true,
    objectId: 'known-object'
  })
  await closing
  await f.api.close()
  expect(f.disposed).toHaveBeenCalledOnce()
})

it('waits for late connection acquisition and retires it after close', async () => {
  const f = fixture()
  const entered = deferred()
  const begin = deferred<AccessConnection<SiaPackedWriter>>()
  vi.mocked(f.adapter.begin).mockImplementation(() => {
    entered.resolve()
    return begin.promise
  })
  const connect = f.api
    .connect('https://indexer.example.invalid', app)
    .catch(() => 'cancelled')
  await entered.promise
  let closed = false
  const closing = f.api.close().then(() => {
    closed = true
  })
  expect(closed).toBe(false)
  begin.resolve(f.connection)
  expect(await connect).toBe('cancelled')
  await closing
  expect(f.connection.dispose).toHaveBeenCalledOnce()
  expect(f.connection.register).not.toHaveBeenCalled()
})

it('reconnects with an isolated key copy and clears adapter input after settlement', async () => {
  const f = fixture()
  const entered = deferred()
  const finish = deferred()
  let received!: Uint8Array
  vi.mocked(f.adapter.reconnect).mockImplementation(
    async (scope, application, key) => {
      expect(scope).toEqual({
        appId: '01'.repeat(32),
        indexerUrl: 'https://indexer.example.invalid/'
      })
      expect(application.name).toBe('Controlled access')
      received = key
      entered.resolve()
      await finish.promise
      return f.session
    }
  )
  const original = new Uint8Array(32).fill(9)
  const reconnect = f.api.reconnect(
    'https://indexer.example.invalid',
    app,
    original
  )
  original.fill(2)
  await entered.promise
  expect([...received]).toEqual(Array(32).fill(9))
  finish.resolve()
  await reconnect
  expect([...received]).toEqual(Array(32).fill(0))
  expect([...original]).toEqual(Array(32).fill(2))
  await f.api.close()
  expect(f.disposed).toHaveBeenCalledOnce()
})

it('retires a session returned after close without replaying registration', async () => {
  const f = fixture()
  const entered = deferred()
  const registration = deferred<AccessSession<SiaPackedWriter>>()
  vi.mocked(f.connection.register).mockImplementation(() => {
    entered.resolve()
    return registration.promise
  })
  await f.api.connect('https://indexer.example.invalid', app)
  f.approval.resolve()
  await f.api.waitForApproval()
  const registering = f.api.register('phrase').then(
    () => 'ready',
    (error: Error) => error.message
  )
  await entered.promise
  const closing = f.api.close()
  try {
    expect(f.disposed).not.toHaveBeenCalled()
  } finally {
    registration.resolve(f.session)
  }
  expect(await registering).toContain('unknown')
  await closing
  expect(f.connection.register).toHaveBeenCalledOnce()
  expect(f.disposed).toHaveBeenCalledOnce()
})

it('rejects malformed reconnect keys without reaching the adapter', async () => {
  const f = fixture()
  await expect(
    f.api.reconnect('https://indexer.example.invalid', app, new Uint8Array(3))
  ).rejects.toThrow('32-byte')
  expect(f.adapter.reconnect).not.toHaveBeenCalled()
  await f.api.close()
})
