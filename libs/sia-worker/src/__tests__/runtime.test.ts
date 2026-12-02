import type { PackedMetadataDraft } from '@sozos/contracts'

import { resetSync, type LogRecord } from '@logtape/logtape'
import { configureSync } from '@logtape/logtape'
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
      register: async () => writer,
      reconnect: async () => writer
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
function collect(): LogRecord[] {
  const records: LogRecord[] = []
  configureSync({
    sinks: { collect: (record: LogRecord) => records.push(record) },
    loggers: [{ category: ['sozos'], lowestLevel: 'debug', sinks: ['collect'] }]
  })
  return records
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
  const records = collect()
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

  const logged = records.find((record) => record.level === 'warning')
  expect(logged, 'a warning record').toBeDefined()
  expect(String(logged?.message.join(''))).toContain(
    'Registration outcome unknown'
  )
  expect(String(logged?.message.join(''))).toContain('403 Forbidden')
})

/**
 * The worker is where a connect attempt spends its time, and the only place that
 * knows which host it is talking to when nothing appears to happen.
 */
it('records the host a connect attempt went to', async () => {
  const records = collect()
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

  const logged = records.find((record) =>
    String(record.message.join('')).includes('sia.example')
  )
  expect(logged, 'a record naming the host').toBeDefined()
  expect(logged?.level).toBe('info')
})
