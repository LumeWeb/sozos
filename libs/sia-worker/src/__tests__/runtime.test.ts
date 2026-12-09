import {
  delay,
  type Meter,
  type PackedMetadataDraft,
  type Span,
  STAGE
} from '@sozos/contracts'

import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder, type LogRecorder } from '@logtape/testing/recorder'
import { afterEach, expect, it, vi } from 'vitest'
import { createWorkerApi } from './test-utils/controlled-factory'

const draft: PackedMetadataDraft = {
  id: 'prepared',
  name: 'a',
  type: 'text/plain',
  directory: '',
  size: 1 as PackedMetadataDraft['size'],
  createdAt: 1,
  updatedAt: 1
}

it('routes object removal only through an addressed, registered worker session', async () => {
  const deleteObject = vi.fn(async (_id: string) => {})
  const api = createWorkerApi({
    initialize: async () => {},
    generateRecoveryPhrase: () => 'fixture',
    builder: () => ({
      requestConnection: async () => {},
      responseUrl: () => 'https://example.invalid/approval',
      waitForApproval: async () => {},
      register: async () => ({ deleteObject }),
      reconnect: async () => ({ deleteObject })
    })
  })
  await expect(api.deleteObject('unregistered', 'old')).rejects.toThrow(
    /Unknown Sia session/
  )
  const connection = await api.connect('https://example.invalid', {
    id: new Uint8Array(32),
    name: 'Test',
    description: 'Fixture',
    serviceUrl: 'https://example.invalid'
  })
  await api.waitForApproval(connection.connectionId)
  const { id: session } = await api.register(connection.connectionId, 'phrase')
  await api.deleteObject(session, 'reviewed-current')
  expect(deleteObject).toHaveBeenCalledExactlyOnceWith('reviewed-current')
  await api.retire()
  await expect(api.deleteObject(session, 'other')).rejects.toThrow()
  expect(deleteObject).toHaveBeenCalledTimes(1)
})

it('does not expose a writer before registration or overlap an approval operation', async () => {
  let approve!: () => void
  const waiting = new Promise<void>((resolve) => {
    approve = resolve
  })
  const writer = { writePacked: vi.fn() }
  const api = createWorkerApi({
    initialize: async () => {},
    generateRecoveryPhrase: () => 'fixture',
    builder: () => ({
      requestConnection: async () => {},
      responseUrl: () => 'https://example.invalid/approval',
      waitForApproval: () => waiting,
      register: async () => writer as never,
      reconnect: async () => writer as never
    })
  })
  await expect(
    api.writePacked('unknown', new ReadableStream(), draft, {
      dataShards: 1,
      parityShards: 1
    })
  ).rejects.toThrow('Unknown Sia session')
  const connection = await api.connect('https://example.invalid', {
    id: new Uint8Array(32),
    name: 'Test',
    description: 'Fixture',
    serviceUrl: 'https://example.invalid'
  })
  const approval = api.waitForApproval(connection.connectionId)
  await expect(api.register(connection.connectionId, 'phrase')).rejects.toThrow(
    'already in progress'
  )
  approve()
  await approval
  expect(
    typeof (await api.register(connection.connectionId, 'phrase')).id
  ).toBe('string')
  expect(writer.writePacked).not.toHaveBeenCalled()
})

it('repeats the provider refusal when a registration is refused', async () => {
  const api = createWorkerApi({
    initialize: async () => {},
    generateRecoveryPhrase: () => 'fixture',
    builder: () => ({
      requestConnection: async () => {},
      responseUrl: () => 'https://example.invalid/approval',
      waitForApproval: async () => {},
      register: async () => {
        throw new Error(
          'client error: indexd responded with an error: 403 Forbidden: app is not preauthorized'
        )
      },
      reconnect: async () => ({})
    })
  })
  const connection = await api.connect('https://example.invalid', {
    id: new Uint8Array(32),
    name: 'Test',
    description: 'Fixture',
    serviceUrl: 'https://example.invalid'
  })
  await api.waitForApproval(connection.connectionId)
  // The outcome is still unknown, so it is still the connection that is spent:
  // what changes is that the refusal now says why.
  await expect(api.register(connection.connectionId, 'phrase')).rejects.toThrow(
    'Sia access registration. Registration outcome unknown. Do not retry this connection. The provider said: client error: indexd responded with an error: 403 Forbidden: app is not preauthorized'
  )
})

/** Records what the worker would have forwarded to the app. */
function collect(): LogRecorder {
  const recorder = createLogRecorder()
  configureSync({
    sinks: { recorder: recorder.sink },
    loggers: [
      { category: ['sozos'], lowestLevel: 'debug', sinks: ['recorder'] }
    ]
  })
  return recorder
}

afterEach(() => {
  resetSync()
})

/**
 * A refusal is the one thing a person cannot reconstruct after the fact: the
 * connection is spent, the panel says the same sentence, and the record has to say
 * which outcome it was and what the provider said.
 */
it('records the outcome a spent connection was spent on', async () => {
  const logs = collect()
  const api = createWorkerApi({
    initialize: async () => {},
    generateRecoveryPhrase: () => 'fixture',
    builder: () => ({
      requestConnection: async () => {},
      responseUrl: () => 'https://example.invalid/approval',
      waitForApproval: async () => {},
      register: async () => {
        throw new Error('403 Forbidden: app is not preauthorized')
      },
      reconnect: async () => ({})
    })
  })
  const connection = await api.connect('https://example.invalid', {
    id: new Uint8Array(32),
    name: 'Test',
    description: 'Fixture',
    serviceUrl: 'https://example.invalid'
  })
  await api.waitForApproval(connection.connectionId)
  await expect(
    api.register(connection.connectionId, 'phrase')
  ).rejects.toThrow()

  logs.assertLogged({
    category: 'sozos.sia.access',
    level: 'warning',
    message: /Registration outcome unknown.*403 Forbidden/
  })
})

/**
 * The worker is where a connect attempt spends its time, and the only place that
 * knows which host it is talking to when nothing appears to happen.
 */
it('records the host a connect attempt went to', async () => {
  const logs = collect()
  const api = createWorkerApi({
    initialize: async () => {},
    generateRecoveryPhrase: () => 'fixture',
    builder: () => ({
      requestConnection: async () => {},
      responseUrl: () => 'https://example.invalid/approval',
      waitForApproval: async () => {},
      register: async () => ({}),
      reconnect: async () => ({})
    })
  })
  void api
    .connect('https://sia.example:9980', {
      id: new Uint8Array(32),
      name: 'Test',
      description: 'Fixture',
      serviceUrl: 'https://sia.example:9980'
    })
    .catch(() => {})
  // The connect promise settles when the approval screen appears, which this
  // fixture never does: let the attempt reach the line it logs.
  await new Promise((resolve) => setTimeout(resolve, 20))

  logs.assertLogged({
    category: 'sozos.sia.access',
    level: 'info',
    message: /sia\.example/
  })
})

it('lets two writes run at once instead of calling the second one busy', async () => {
  // Two bins in flight is the whole point of the run's rails: the SDK keeps each
  // packed upload's state to itself, so a second write is work, not a refusal.
  const started: string[] = []
  const releases: (() => void)[] = []
  const writePacked = vi.fn(
    async (_data: ReadableStream, metadata: PackedMetadataDraft) => {
      started.push(metadata.name)
      await new Promise<void>((resolve) => releases.push(resolve))
      return { success: true as const, objectId: `object-${metadata.name}` }
    }
  )
  const api = createWorkerApi({
    initialize: async () => {},
    generateRecoveryPhrase: () => 'fixture',
    builder: () => ({
      requestConnection: async () => {},
      responseUrl: () => 'https://example.invalid/approval',
      waitForApproval: async () => {},
      register: async () => ({ writePacked }),
      reconnect: async () => ({ writePacked })
    })
  })
  const connection = await api.connect('https://example.invalid', {
    id: new Uint8Array(32),
    name: 'Test',
    description: 'Fixture',
    serviceUrl: 'https://example.invalid'
  })
  await api.waitForApproval(connection.connectionId)
  const { id: session } = await api.register(connection.connectionId, 'phrase')

  const one = api.writePacked(
    session,
    new ReadableStream(),
    { ...draft, name: 'one.bin' },
    { dataShards: 1, parityShards: 1 }
  )
  const two = api.writePacked(
    session,
    new ReadableStream(),
    { ...draft, name: 'two.bin' },
    { dataShards: 1, parityShards: 1 }
  )

  await vi.waitFor(() => expect(started).toEqual(['one.bin', 'two.bin']))
  for (const release of releases) release()
  const results = await Promise.all([one, two])
  expect(results.map((result) => result.success)).toEqual([true, true])
  await api.retire()
})

it('echoes the identifier a write asked with, so a second upload is not its report', async () => {
  const posted: unknown[] = []
  vi.stubGlobal('postMessage', (message: unknown) => posted.push(message))
  const writePacked = vi.fn(
    async (
      _data: ReadableStream,
      metadata: PackedMetadataDraft,
      options: { onSending?(progress: unknown): void }
    ) => {
      options.onSending?.({
        parts: 1,
        totalParts: 2,
        bytes: 1,
        totalBytes: 2,
        elapsedMs: 1
      })
      return { success: true as const, objectId: `object-${metadata.name}` }
    }
  )
  const api = createWorkerApi({
    initialize: async () => {},
    generateRecoveryPhrase: () => 'fixture',
    builder: () => ({
      requestConnection: async () => {},
      responseUrl: () => 'https://example.invalid/approval',
      waitForApproval: async () => {},
      register: async () => ({ writePacked }),
      reconnect: async () => ({ writePacked })
    })
  })
  const connection = await api.connect('https://example.invalid', {
    id: new Uint8Array(32),
    name: 'Test',
    description: 'Fixture',
    serviceUrl: 'https://example.invalid'
  })
  await api.waitForApproval(connection.connectionId)
  const { id: session } = await api.register(connection.connectionId, 'phrase')

  await api.writePacked(
    session,
    new ReadableStream(),
    { ...draft, name: 'one.bin' },
    { dataShards: 1, parityShards: 1, progress: 'upload-one' }
  )

  expect(posted).toHaveLength(1)
  expect(posted[0]).toMatchObject({ sozosSendingId: 'upload-one' })
  await api.retire()
  vi.unstubAllGlobals()
})

it('retires through an operation that failed while retirement began', async () => {
  // A describe that saw a changed account is that call's answer, not a cleanup
  // failure: retirement waits for it and still settles.
  const writePacked = vi.fn()
  const describe = vi.fn(async () => {
    throw new Error('The connected Sia account changed.')
  })
  const api = createWorkerApi({
    initialize: async () => {},
    generateRecoveryPhrase: () => 'fixture',
    builder: () => ({
      requestConnection: async () => {},
      responseUrl: () => 'https://example.invalid/approval',
      waitForApproval: async () => {},
      register: async () => ({ writePacked, describe }),
      reconnect: async () => ({ writePacked, describe })
    })
  })
  const connection = await api.connect('https://example.invalid', {
    id: new Uint8Array(32),
    name: 'Test',
    description: 'Fixture',
    serviceUrl: 'https://example.invalid'
  })
  await api.waitForApproval(connection.connectionId)
  const { id: session } = await api.register(connection.connectionId, 'phrase')

  const failed = api.describe(session).catch((error: Error) => error.message)
  await expect(api.retire()).resolves.toBeUndefined()
  expect(await failed).toContain('changed')
})

it('reads an account’s space from the session that was handed over', async () => {
  const account = vi.fn(async () => ({
    limitBytes: 20,
    pinnedBytes: 5,
    freeBytes: 15,
    lastUsedAt: 1_700_000_000_000
  }))
  const api = createWorkerApi({
    initialize: async () => {},
    generateRecoveryPhrase: () => 'fixture',
    builder: () => ({
      requestConnection: async () => {},
      responseUrl: () => 'https://example.invalid/approval',
      waitForApproval: async () => {},
      register: async () => ({ account }),
      reconnect: async () => ({ account })
    })
  })
  const connection = await api.connect('https://example.invalid', {
    id: new Uint8Array(32),
    name: 'Test',
    description: 'Fixture',
    serviceUrl: 'https://example.invalid'
  })
  await api.waitForApproval(connection.connectionId)
  const { id: session } = await api.register(connection.connectionId, 'phrase')
  expect(await api.account(session)).toEqual({
    limitBytes: 20,
    pinnedBytes: 5,
    freeBytes: 15,
    lastUsedAt: 1_700_000_000_000
  })
  await api.retire()
  await expect(api.account(session)).rejects.toThrow(/retired/)
})

it('keeps the spans of a write that failed, for the caller to take', async () => {
  const writePacked = vi.fn(
    async (
      _data: ReadableStream,
      _metadata: PackedMetadataDraft,
      options: { meter?: { begin(name: 'commit'): { end(): void } } }
    ) => {
      const commit = options.meter?.begin('commit')
      commit?.end()
      throw new Error('the destination refused the block')
    }
  )
  const api = createWorkerApi({
    initialize: async () => {},
    generateRecoveryPhrase: () => 'fixture',
    builder: () => ({
      requestConnection: async () => {},
      responseUrl: () => 'https://example.invalid/approval',
      waitForApproval: async () => {},
      register: async () => ({ writePacked }) as never,
      reconnect: async () => ({ writePacked }) as never
    })
  })
  const connection = await api.connect('https://example.invalid', {
    id: new Uint8Array(32),
    name: 'Test',
    description: 'Fixture',
    serviceUrl: 'https://example.invalid'
  })
  await api.waitForApproval(connection.connectionId)
  const { id: session } = await api.register(connection.connectionId, 'phrase')

  const posted: { sozosSpans?: readonly Span[]; sozosTrace?: string }[] = []
  const post = globalThis.postMessage
  ;(
    globalThis as unknown as { postMessage: (message: unknown) => void }
  ).postMessage = (message) => posted.push(message as never)
  try {
    await expect(
      api.writePacked(session, new ReadableStream(), draft, {
        dataShards: 1,
        parityShards: 1,
        trace: 'a-file'
      } as never)
    ).rejects.toThrow('the destination refused the block')
  } finally {
    ;(globalThis as unknown as { postMessage: typeof post }).postMessage = post
  }

  // The commit span was closed before the write rejected, so it is posted with the
  // trace it ran under rather than asked for afterwards.
  const carried = posted.find((message) => message.sozosTrace === 'a-file')
  expect(carried?.sozosSpans?.map((span) => span.name)).toContain('commit')
  await api.retire()
})

it('measures in the worker without growing a timeline nothing reads', async () => {
  const writePacked = vi.fn(
    async (
      _data: ReadableStream,
      _metadata: PackedMetadataDraft,
      options: { meter?: Meter }
    ) => {
      const commit = options.meter?.begin('commit', {})
      commit?.move(4)
      commit?.end()
      return { success: true as const, objectId: 'acknowledged' }
    }
  )
  const api = createWorkerApi({
    initialize: async () => {},
    generateRecoveryPhrase: () => 'fixture',
    builder: () => ({
      requestConnection: async () => {},
      responseUrl: () => 'https://example.invalid/approval',
      waitForApproval: async () => {},
      register: async () => ({ writePacked }) as never,
      reconnect: async () => ({ writePacked }) as never
    })
  })
  const connection = await api.connect('https://example.invalid', {
    id: new Uint8Array(32),
    name: 'Test',
    description: 'Fixture',
    serviceUrl: 'https://example.invalid'
  })
  await api.waitForApproval(connection.connectionId)
  const { id: session } = await api.register(connection.connectionId, 'phrase')
  const posted: { sozosSpans?: readonly Span[]; sozosTrace?: string }[] = []
  const post = globalThis.postMessage
  ;(
    globalThis as unknown as { postMessage: (message: unknown) => void }
  ).postMessage = (message) => posted.push(message as never)
  try {
    await api.writePacked(session, new ReadableStream(), draft, {
      dataShards: 1,
      parityShards: 1,
      trace: 'a-file'
    } as never)
  } finally {
    ;(globalThis as unknown as { postMessage: typeof post }).postMessage = post
  }
  // A worker's spans travel as data, so each write answers for its own without a
  // store that grows with the run.
  expect(
    posted.find((m) => m.sozosTrace === 'a-file')?.sozosSpans
  ).toHaveLength(1)
  expect(
    performance
      .getEntriesByType('measure')
      .filter((entry) => entry.name.startsWith('sozos:'))
  ).toEqual([])
  await api.retire()
})

it('posts only the spans of the write that just ran, not the ones before it', async () => {
  const writer = {
    writePacked: async (
      _data: ReadableStream<Uint8Array>,
      _metadata: unknown,
      options: { meter?: { begin(name: 'commit'): { end(): void } } }
    ) => {
      await delay(1)
      options.meter?.begin('commit').end()
      return { success: true as const, objectId: 'object-1' }
    }
  }
  const api = createWorkerApi({
    initialize: async () => {},
    generateRecoveryPhrase: () => 'fixture',
    builder: () => ({
      requestConnection: async () => {},
      responseUrl: () => 'https://example.invalid/approval',
      waitForApproval: async () => {},
      register: async () => writer as never,
      reconnect: async () => writer as never
    })
  })
  const connection = await api.connect('https://example.invalid', {
    id: new Uint8Array(32),
    name: 'Test',
    description: 'Fixture',
    serviceUrl: 'https://example.invalid'
  })
  await api.waitForApproval(connection.connectionId)
  const { id: session } = await api.register(connection.connectionId, 'phrase')

  const posted: { sozosSpans?: readonly Span[]; sozosTrace?: string }[] = []
  const post = globalThis.postMessage
  ;(
    globalThis as unknown as { postMessage: (message: unknown) => void }
  ).postMessage = (message) => posted.push(message as never)
  try {
    for (const trace of ['first-file', 'second-file'])
      // oxlint-disable-next-line no-await-in-loop -- the second write follows the first
      await api.writePacked(session, new ReadableStream(), draft, {
        dataShards: 1,
        parityShards: 1,
        trace
      } as never)
  } finally {
    ;(globalThis as unknown as { postMessage: typeof post }).postMessage = post
  }

  const second = posted.filter(
    (message) => message.sozosTrace === 'second-file'
  )
  expect(second).toHaveLength(1)
  // The first write's spans were posted already and are not this write's report.
  expect(
    second[0]!.sozosSpans!.filter((span) => span.name === STAGE.commit)
  ).toHaveLength(1)
  await api.retire()
})
