import type { PackedMetadataDraft } from '@sozos/contracts'

import { expect, it, vi } from 'vitest'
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
