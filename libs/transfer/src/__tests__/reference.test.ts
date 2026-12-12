import { SelectionKind, ExecutionStatus, OUTCOME } from '@sozos/contracts'
import { it, expect, vi } from 'vitest'
import { createStorage } from 'unstorage'
import memoryDriver from 'unstorage/drivers/memory'
import { TransferCoordinator } from '../transfer-coordinator'
import { readStoredCheckpoint } from '@sozos/persist'
import { corruptPlan, recordKey } from './test-records'
import type { ReferenceCopyClient } from '@sozos/contracts'

async function fixture(count = 1) {
  const storage = createStorage({ driver: memoryDriver() })
  let underLease = false
  const lease = {
    async withExclusive<T>(
      _id: string,
      work: (held: { lost: AbortSignal; assertHeld(): void }) => Promise<T>
    ) {
      underLease = true
      try {
        return await work({
          lost: new AbortController().signal,
          assertHeld() {
            if (!underLease) throw new Error('not held')
          }
        })
      } finally {
        underLease = false
      }
    }
  }
  const coordinator = new TransferCoordinator(storage, lease)
  const binding = {
    adapter: 'sia-storage',
    deployment: 'https://example.invalid',
    principal: 'account',
    namespace: 'a',
    root: 'objects',
    applicationId: 'a',
    credentialPublicId: 'key'
  }
  const client: ReferenceCopyClient = {
    describe: vi.fn(async () => ({
      source: binding,
      destination: { ...binding, namespace: 'b', applicationId: 'b' }
    })),
    inspect: vi.fn(async (id) => ({
      objectId: id,
      size: 0,
      metadata: [255, 0]
    })),
    copy: vi.fn(async (_bindings, source) => {
      expect(underLease).toBe(true)
      const cp = await readStoredCheckpoint(storage, plan.id)
      expect(
        cp!.plan.items.find(
          (i) =>
            i.selection.kind === SelectionKind.Object &&
            i.selection.object.objectId === source.objectId
        )?.attemptId
      ).toBeTruthy()
      return { success: true as const, objectId: source.objectId }
    })
  }
  const plan = await coordinator.prepareReference(
    client,
    Array.from({ length: count }, (_, i) => ({
      objectId: `object-${i}`,
      policy: {
        metadata: { kind: 'preserve' as const },
        conflict: 'allow-native-upsert' as const
      }
    }))
  )
  return { coordinator, client, plan, storage }
}
it('uses the shared leased ledger for explicit reference route with zero payload progress', async () => {
  const f = await fixture()
  const results = await f.coordinator.executeReference(f.plan, f.client)
  expect(results[0]).toMatchObject({ success: true, objectId: 'object-0' })
  expect(f.coordinator.getSnapshot()).toMatchObject({
    status: ExecutionStatus.Completed,
    durable: true,
    progress: { bytesTransferred: 0, completedCount: 1 }
  })
  expect(Object.isFrozen(f.coordinator.getSnapshot()!.plan)).toBe(true)
})
it('rejects changed reviewed opaque policy under lease before any pin', async () => {
  const f = await fixture()
  await corruptPlan(f.storage, f.plan.id, (stored) => {
    stored.items[0]!.selection.policy.metadata = {
      kind: 'replace',
      bytes: [10]
    }
  })
  await expect(
    f.coordinator.executeReference(f.plan, f.client)
  ).rejects.toThrow('changed since review')
  expect(f.client.copy).not.toHaveBeenCalled()
})
it('quarantines lost pin reply and never automatically replays after reload', async () => {
  const f = await fixture()
  vi.mocked(f.client.copy).mockRejectedValue(new Error('lost reply'))
  await f.coordinator.executeReference(f.plan, f.client)
  expect(f.coordinator.getSnapshot()).toMatchObject({
    status: ExecutionStatus.NeedsReconciliation
  })
  await f.coordinator.executeReference(f.plan, f.client)
  expect(f.client.copy).toHaveBeenCalledTimes(1)
})
it('stops further copies when an outcome cannot be persisted', async () => {
  const f = await fixture(2)
  const original = f.storage.setItem.bind(f.storage)
  vi.spyOn(f.storage, 'setItem').mockImplementation(
    async (key, value, opts) => {
      if (
        key === recordKey(f.plan.id) &&
        (value as { outcome?: { kind?: string } }).outcome?.kind ===
          OUTCOME.committed
      )
        throw new Error('disk failed')
      return original(key, value, opts)
    }
  )
  await expect(
    f.coordinator.executeReference(f.plan, f.client)
  ).rejects.toThrow('Couldn’t save the upload result')
  expect(f.client.copy).toHaveBeenCalledTimes(1)
  expect(f.coordinator.getSnapshot()).toMatchObject({
    durable: false,
    status: ExecutionStatus.NeedsReconciliation
  })
})
it('fresh source changes reject before effect', async () => {
  const f = await fixture()
  vi.mocked(f.client.inspect).mockResolvedValue({
    objectId: 'object-0',
    size: 0,
    metadata: [1]
  })
  await f.coordinator.executeReference(f.plan, f.client)
  expect(f.client.copy).not.toHaveBeenCalled()
  expect(f.coordinator.getSnapshot()!.plan.items[0]!.outcome?.kind).toBe(
    'known-not-committed'
  )
})
it('reload cannot execute saved selectors until authorized endpoint descriptions are reacquired', async () => {
  const f = await fixture()
  const reloaded = new TransferCoordinator(f.storage, {
    async withExclusive(_id, work) {
      return work({ lost: new AbortController().signal, assertHeld() {} })
    }
  })
  vi.mocked(f.client.describe).mockRejectedValue(
    new Error('reconnect required')
  )
  await expect(reloaded.executeReference(f.plan, f.client)).rejects.toThrow(
    'reconnect required'
  )
  expect(f.client.copy).not.toHaveBeenCalled()
  const cp = await readStoredCheckpoint(f.storage, f.plan.id)
  expect(cp?.plan.items[0]!.attemptId).toBeUndefined()
})
it('reference interruption preserves unattempted next items and acknowledged IDs', async () => {
  const f = await fixture(2)
  vi.mocked(f.client.copy).mockImplementation(async (_bindings, source) => {
    f.coordinator.interrupt()
    return { success: true as const, objectId: source.objectId }
  })
  await f.coordinator.executeReference(f.plan, f.client)
  expect(f.client.copy).toHaveBeenCalledTimes(1)
  expect(f.coordinator.getSnapshot()).toMatchObject({
    status: ExecutionStatus.Interrupted,
    progress: { completedCount: 1, pendingCount: 1, bytesTransferred: 0 }
  })
  expect(f.coordinator.getSnapshot()!.plan.items[0]!.objectId).toBe('object-0')
})
it('rejects malformed persisted reference policy before native copy', async () => {
  const f = await fixture()
  await corruptPlan(f.storage, f.plan.id, (stored) => {
    delete stored.items[0]!.selection.policy.conflict
  })
  await expect(
    f.coordinator.executeReference(f.plan, f.client)
  ).rejects.toThrow(/Invalid.*saved import/)
  expect(f.client.copy).not.toHaveBeenCalled()
})
it('defaults to preserving metadata and isolates reviewed intent from a mutating operation client', async () => {
  const f = await fixture()
  const plan = await f.coordinator.prepareReference(f.client, [
    { objectId: 'object-default', policy: { conflict: 'allow-native-upsert' } }
  ])
  expect(plan.items[0]!.selection.policy.metadata).toEqual({ kind: 'preserve' })
  vi.mocked(f.client.copy).mockImplementation(
    async (bindings, descriptor, policy) => {
      bindings.source.principal = 'mutated'
      descriptor.objectId = 'mutated'
      policy.metadata = { kind: 'replace', bytes: [1] }
      return { success: true as const, objectId: 'object-default' }
    }
  )
  await f.coordinator.executeReference(plan, f.client)
  const item = f.coordinator.getSnapshot()!.plan.items[0]!
  expect(item.selection).toEqual({
    kind: SelectionKind.Object,
    object: { objectId: 'object-default', size: 0, metadata: [255, 0] },
    policy: { conflict: 'allow-native-upsert', metadata: { kind: 'preserve' } }
  })
  expect(f.coordinator.getSnapshot()!.plan.source.principal).toBe('account')
})
it('snapshots reused inbound descriptors and nested metadata so reviewed A then B actually copy A then B', async () => {
  const f = await fixture()
  const facts = {
    A: { size: 3, metadata: [11, 22] },
    B: { size: 7, metadata: [33, 44, 55] }
  }
  const metadata: number[] = []
  const shared = { objectId: '', size: 0, metadata }
  vi.mocked(f.client.inspect).mockImplementation(async (id) => {
    const fact = facts[id as keyof typeof facts]
    shared.objectId = id
    shared.size = fact.size
    metadata.splice(0, metadata.length, ...fact.metadata)
    return shared
  })
  const copied: { id: string; size: number; metadata: readonly number[] }[] = []
  vi.mocked(f.client.copy).mockImplementation(async (_bindings, source) => {
    const fact = facts[source.objectId as keyof typeof facts]
    expect(source.size).toBe(fact.size)
    expect(source.metadata).toEqual(fact.metadata)
    copied.push({
      id: source.objectId,
      size: source.size,
      metadata: [...source.metadata]
    })
    return { success: true as const, objectId: source.objectId }
  })
  const plan = await f.coordinator.prepareReference(
    f.client,
    ['A', 'B'].map((objectId) => ({
      objectId,
      policy: { conflict: 'allow-native-upsert' as const }
    }))
  )
  expect(
    plan.items.map((i) => ({
      selector: i.selection.object.objectId,
      size: i.selection.object.size,
      metadata: i.selection.object.metadata
    }))
  ).toEqual([
    { selector: 'A', size: 3, metadata: [11, 22] },
    { selector: 'B', size: 7, metadata: [33, 44, 55] }
  ])
  await f.coordinator.executeReference(plan, f.client)
  expect(copied).toEqual([
    { id: 'A', size: 3, metadata: [11, 22] },
    { id: 'B', size: 7, metadata: [33, 44, 55] }
  ])
  expect(f.coordinator.getSnapshot()!.status).toBe('completed')
})
it('snapshots describe bindings before inspection can mutate the client-owned nested binding objects', async () => {
  const f = await fixture()
  const bindings = await f.client.describe()
  vi.mocked(f.client.describe).mockResolvedValue(bindings)
  vi.mocked(f.client.inspect).mockImplementation(async (id) => {
    bindings.source.principal = 'changed-during-inspection'
    bindings.destination.credentialPublicId = 'changed-during-inspection'
    return { objectId: id, size: 0, metadata: [9] }
  })
  const plan = await f.coordinator.prepareReference(f.client, [
    { objectId: 'A', policy: { conflict: 'allow-native-upsert' } }
  ])
  expect(plan.source.principal).toBe('account')
  expect(plan.destination.credentialPublicId).toBe('key')
})
it('snapshots nested metadata even when a client returns distinct descriptor objects sharing one byte array', async () => {
  const f = await fixture()
  const metadata = [1]
  vi.mocked(f.client.inspect).mockImplementation(async (id) => {
    metadata[0] = id === 'A' ? 19 : 255
    return { objectId: id, size: 0, metadata }
  })
  const plan = await f.coordinator.prepareReference(
    f.client,
    ['A', 'B'].map((objectId) => ({
      objectId,
      policy: { conflict: 'allow-native-upsert' as const }
    }))
  )
  expect(plan.items.map((i) => i.selection.object.metadata)).toEqual([
    [19],
    [255]
  ])
})
