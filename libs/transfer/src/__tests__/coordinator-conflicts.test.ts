// Reviewed choices: what a person decided about a collision, and what the
// engine refuses to do with that decision when the source has moved on.
import { readStoredCheckpoint } from '@sozos/persist'
import { fixture } from './test-fixture'
import {
  NOT_COMMITTED,
  ItemState,
  SelectionKind,
  OUTCOME
} from '@sozos/contracts'
import type { ByteTransferPlan } from '@sozos/contracts'
import { expect, it, vi } from 'vitest'

it('finishes an all-skipped review without starting a transfer or losing its checkpoint', async () => {
  const f = await fixture(2)
  await expect(f.engine.finishWithoutWrites(f.plan)).rejects.toThrow(
    /unresolved/i
  )
  const reviewed = await f.engine.setCollisionSkips(f.plan, ['/a0', '/a1'])
  await f.engine.finishWithoutWrites(reviewed)
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.target.writeFile).not.toHaveBeenCalled()
  expect(await f.storage.getItem(`review-finished:${reviewed.id}`)).toEqual({
    version: 1,
    jobId: reviewed.id
  })
  expect(
    (await readStoredCheckpoint(f.storage, reviewed.id))?.plan.items.map(
      (item) => item.state
    )
  ).toEqual(['skipped', 'skipped'])
  await expect(
    f.engine.executeBytes(reviewed, f.source, f.target)
  ).rejects.toThrow(/review already finished/i)
})

it('persists bulk choices for 25 conflicts beyond one review screen without transferring', async () => {
  const f = await fixture(25)
  const paths = f.plan.items.map((item) => item.selection.file.path)
  const skipped = await f.engine.setCollisionSkips(f.plan, paths)
  expect(skipped.items).toHaveLength(25)
  expect(skipped.items.every((item) => item.state === ItemState.Skipped)).toBe(
    true
  )
  expect(
    (await readStoredCheckpoint(f.storage, f.plan.id))?.plan.items.every(
      (item) => item.state === ItemState.Skipped
    )
  ).toBe(true)
  const restored = await f.engine.setCollisionSkips(skipped, [])
  const inspectExisting = vi.fn(async (requested: readonly string[]) =>
    requested.map((path) => ({ path, id: `current:${path}`, size: 0 }))
  )
  Object.assign(f.target, {
    inspectExisting,
    overwrite: {
      observeCurrent: async (path: string) => ({ id: `current:${path}` }),
      uploadThenRemoveCurrent: vi.fn()
    }
  })
  const replaced = await f.engine.setCollisionOverwrites(
    restored,
    f.target,
    paths.map((path) => ({ path, observedId: `current:${path}` }))
  )
  expect(replaced.items).toHaveLength(25)
  expect(
    replaced.items.every(
      (item) => item.selection.conflict?.action === 'overwrite-current'
    )
  ).toBe(true)
  expect(
    (await readStoredCheckpoint(f.storage, f.plan.id))?.plan.items.every(
      (item) =>
        item.selection.kind === SelectionKind.File &&
        item.selection.conflict?.action === 'overwrite-current'
    )
  ).toBe(true)
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.target.writeFile).not.toHaveBeenCalled()
  expect(inspectExisting).not.toHaveBeenCalled()
})

it('persists selective collision skips and never reads or writes skipped files', async () => {
  const f = await fixture(2)
  const reviewed = await f.engine.setCollisionSkips(f.plan, ['/a0'])
  expect(reviewed.items[0]?.outcome).toEqual({
    kind: OUTCOME.knownNotCommitted,
    reason: NOT_COMMITTED.collisionSkipped
  })
  expect(
    (await readStoredCheckpoint(f.storage, f.plan.id))?.plan.items[0]?.state
  ).toBe('skipped')
  f.target.inspectExisting = vi.fn(async () => [])
  const results = await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(results[0]?.success).toBe(false)
  expect(f.source.readFile).toHaveBeenCalledTimes(1)
  expect(f.target.writeFile).toHaveBeenCalledTimes(1)
  expect(f.target.writeFile).toHaveBeenCalledWith(
    '/a1',
    expect.anything(),
    expect.anything()
  )
})

it('adds a version only after saving the observed conflict and keeps create-only writes separate', async () => {
  const f = await fixture()
  const addVersion = vi.fn(async (path: string) => ({
    success: true,
    path,
    objectId: 'new-object'
  }))
  Object.assign(f.target, {
    versions: { addVersion },
    inspectExisting: vi.fn(async () => [
      { id: 'old-object', path: '/a0', size: 1 }
    ])
  })
  const reviewed = await f.engine.setCollisionVersionAdds(f.plan, f.target, [
    { path: '/a0', observedIds: ['old-object'] }
  ])
  expect(reviewed.items[0]?.selection.conflict).toEqual({
    action: 'add-version',
    observedIds: ['old-object']
  })
  expect((await readStoredCheckpoint(f.storage, reviewed.id))?.version).toBe(0)
  await expect(
    f.engine.executeBytes(f.plan, f.source, f.target)
  ).rejects.toThrow(/saved transfer changed/i)
  const results = await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(results[0]?.success).toBe(true)
  expect(addVersion).toHaveBeenCalledOnce()
  expect(addVersion).toHaveBeenCalledWith(
    '/a0',
    expect.anything(),
    expect.anything()
  )
  expect(f.target.writeFile).not.toHaveBeenCalled()
})

it('keeps an independently reviewed replacement when another file is added as a version', async () => {
  const f = await fixture(2)
  Object.assign(f.target, {
    replacement: {
      observeCurrent: vi.fn(async () => ({
        id: 'existing-a0',
        token: 'current-a0'
      })),
      replaceIfCurrent: vi.fn()
    },
    versions: { addVersion: vi.fn() },
    inspectExisting: vi.fn(async (paths: readonly string[]) =>
      paths.map((path) => ({
        id: path === '/a0' ? 'existing-a0' : 'existing-a1',
        path,
        size: 1
      }))
    )
  })
  const replacement = await f.engine.setCollisionReplacements(
    f.plan,
    f.target,
    [{ path: '/a0', observedId: 'existing-a0' }]
  )
  const both = await f.engine.setCollisionVersionAdds(replacement, f.target, [
    { path: '/a1', observedIds: ['existing-a1'] }
  ])
  expect(both.items[0]?.selection.conflict).toEqual({
    action: 'replace-if-current',
    observedId: 'existing-a0',
    expectedToken: 'current-a0'
  })
  expect(both.items[1]?.selection.conflict).toEqual({
    action: 'add-version',
    observedIds: ['existing-a1']
  })
  const cleared = await f.engine.setCollisionVersionAdds(both, f.target, [])
  expect(cleared.items[0]?.selection.conflict).toEqual({
    action: 'replace-if-current',
    observedId: 'existing-a0',
    expectedToken: 'current-a0'
  })
  expect(cleared.items[1]?.selection.conflict).toBeUndefined()
})

it('blocks a changed version stack before reading source bytes and requires another review', async () => {
  const f = await fixture()
  const addVersion = vi.fn()
  const inspectExisting = vi
    .fn()
    .mockResolvedValueOnce([{ id: 'old-object', path: '/a0', size: 1 }])
    .mockResolvedValueOnce([{ id: 'new-object', path: '/a0', size: 1 }])
    .mockResolvedValueOnce([{ id: 'new-object', path: '/a0', size: 1 }])
  Object.assign(f.target, { versions: { addVersion }, inspectExisting })
  const reviewed = await f.engine.setCollisionVersionAdds(f.plan, f.target, [
    { path: '/a0', observedIds: ['old-object'] }
  ])
  const first = await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(first[0]?.item.outcome).toEqual({
    kind: OUTCOME.knownNotCommitted,
    reason: NOT_COMMITTED.freshReviewRequired
  })
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(addVersion).not.toHaveBeenCalled()
  const saved = (await readStoredCheckpoint(f.storage, reviewed.id))!
    .plan as ByteTransferPlan
  const updated = await f.engine.setCollisionVersionAdds(saved, f.target, [
    { path: '/a0', observedIds: ['new-object'] }
  ])
  expect(updated.items[0]?.selection.conflict).toEqual({
    action: 'add-version',
    observedIds: ['new-object']
  })
})

it('saves multiple reviewed overwrites without touching skipped files or starting uploads', async () => {
  const f = await fixture(3)
  const observeCurrent = vi.fn(async (path: string) => ({
    id: `current:${path}`
  }))
  const uploadThenRemoveCurrent = vi.fn()
  Object.assign(f.target, {
    inspectExisting: vi.fn(async () => []),
    overwrite: { observeCurrent, uploadThenRemoveCurrent }
  })
  const skipped = await f.engine.setCollisionSkips(f.plan, ['/a1'])
  const reviewed = await f.engine.setCollisionOverwrites(skipped, f.target, [
    { path: '/a0', observedId: 'current:/a0' },
    { path: '/a2', observedId: 'current:/a2' }
  ])
  expect(
    reviewed.items.map((item) => item.selection.conflict?.action ?? item.state)
  ).toEqual(['overwrite-current', 'skipped', 'overwrite-current'])
  expect(
    (await readStoredCheckpoint(f.storage, reviewed.id))?.plan.items[1]?.state
  ).toBe('skipped')
  expect(observeCurrent).toHaveBeenCalledTimes(2)
  // A published snapshot carries the choices as they are now, not the ones frozen
  // before the review changed.
  const published = (index: number) => {
    const selection = f.engine.getSnapshot()!.plan.items[index]!.selection
    return selection.kind === SelectionKind.File
      ? selection.conflict
      : undefined
  }
  expect(published(0)?.action).toBe('overwrite-current')
  const cleared = await f.engine.setCollisionOverwrites(reviewed, f.target, [])
  expect(
    cleared.items.map((item) => item.selection.conflict?.action ?? item.state)
  ).toEqual(['pending', 'skipped', 'pending'])
  expect(published(0)).toBeUndefined()
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.target.writeFile).not.toHaveBeenCalled()
  expect(uploadThenRemoveCurrent).not.toHaveBeenCalled()
})

it('records a confirmed overwrite upload before removing only the reviewed current object', async () => {
  const f = await fixture()
  const observeCurrent = vi.fn(async () => ({ id: 'current' }))
  const remove = vi.fn()
  Object.assign(f.target, {
    inspectExisting: vi.fn(async () => [
      { path: '/a0', id: 'current', size: 1 }
    ]),
    overwrite: {
      observeCurrent,
      uploadThenRemoveCurrent: vi.fn(
        async (
          path: string,
          id: string,
          _data: ReadableStream<Uint8Array>,
          _metadata: unknown,
          recorded: (result: {
            success: true
            path: string
            objectId: string
          }) => Promise<void>
        ) => {
          expect(id).toBe('current')
          await recorded({ success: true, path, objectId: 'replacement' })
          const saved = await readStoredCheckpoint(f.storage, f.plan.id)
          expect(saved?.plan.items[0]?.state).toBe('in_progress')
          expect(saved?.plan.items[0]?.objectId).toBe('replacement')
          expect(saved?.plan.items[0]?.outcome).toBeUndefined()
          remove(id)
          return { success: true, path, objectId: 'replacement' }
        }
      )
    }
  })
  const reviewed = await f.engine.setCollisionOverwrites(f.plan, f.target, [
    { path: '/a0', observedId: 'current' }
  ])
  const results = await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(results[0]?.item.outcome).toEqual({ kind: OUTCOME.committed })
  expect(remove).toHaveBeenCalledExactlyOnceWith('current')
  expect(f.target.writeFile).not.toHaveBeenCalled()
})

it('requires fresh review when the current object changes before an overwrite reads source bytes', async () => {
  const f = await fixture()
  const uploadThenRemoveCurrent = vi.fn()
  Object.assign(f.target, {
    inspectExisting: vi.fn(async () => [{ path: '/a0', id: 'old', size: 1 }]),
    overwrite: {
      observeCurrent: vi
        .fn()
        .mockResolvedValueOnce({ id: 'old' })
        .mockResolvedValueOnce({ id: 'different' }),
      uploadThenRemoveCurrent
    }
  })
  const reviewed = await f.engine.setCollisionOverwrites(f.plan, f.target, [
    { path: '/a0', observedId: 'old' }
  ])
  const [result] = await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(result?.item.outcome).toEqual({
    kind: OUTCOME.knownNotCommitted,
    reason: NOT_COMMITTED.freshReviewRequired
  })
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(uploadThenRemoveCurrent).not.toHaveBeenCalled()
})

it('does not retry an overwrite if removal has an uncertain outcome', async () => {
  const f = await fixture()
  const uploadThenRemoveCurrent = vi.fn(
    async (
      path: string,
      _id: string,
      _data: ReadableStream<Uint8Array>,
      _metadata: unknown,
      recorded: (result: {
        success: true
        path: string
        objectId: string
      }) => Promise<void>
    ) => {
      await recorded({ success: true, path, objectId: 'replacement' })
      return {
        success: false,
        effect: 'unknown',
        path,
        objectId: 'replacement',
        retryable: false,
        error: 'delete response lost'
      } as const
    }
  )
  Object.assign(f.target, {
    inspectExisting: vi.fn(async () => [
      { path: '/a0', id: 'current', size: 1 }
    ]),
    overwrite: {
      observeCurrent: vi.fn(async () => ({ id: 'current' })),
      uploadThenRemoveCurrent
    }
  })
  const reviewed = await f.engine.setCollisionOverwrites(f.plan, f.target, [
    { path: '/a0', observedId: 'current' }
  ])
  const [result] = await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(result?.item.outcome).toEqual({ kind: OUTCOME.unknown })
  expect(result?.item.objectId).toBe('replacement')
  await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(uploadThenRemoveCurrent).toHaveBeenCalledTimes(1)
  expect(f.source.readFile).toHaveBeenCalledTimes(1)
})

it('does not confuse distinct opaque version ID arrays that share a joined string', async () => {
  const f = await fixture()
  const inspectExisting = vi
    .fn()
    .mockResolvedValueOnce([
      { id: 'a\0b', path: '/a0', size: 1 },
      { id: 'c', path: '/a0', size: 1 }
    ])
    .mockResolvedValueOnce([
      { id: 'a', path: '/a0', size: 1 },
      { id: 'b\0c', path: '/a0', size: 1 }
    ])
  const addVersion = vi.fn(async (path: string) => ({
    success: true,
    path,
    objectId: 'new-object'
  }))
  Object.assign(f.target, { versions: { addVersion }, inspectExisting })
  const reviewed = await f.engine.setCollisionVersionAdds(f.plan, f.target, [
    { path: '/a0', observedIds: ['a\0b', 'c'] }
  ])
  const results = await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(results[0]?.item.outcome).toEqual({
    kind: OUTCOME.knownNotCommitted,
    reason: NOT_COMMITTED.freshReviewRequired
  })
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(addVersion).not.toHaveBeenCalled()
})

it('does not retry an uncertain version addition or convert it to a fresh choice', async () => {
  const f = await fixture()
  const addVersion = vi.fn(async (path: string) => ({
    success: false,
    path,
    error: 'Reply lost',
    retryable: true
  }))
  Object.assign(f.target, {
    versions: { addVersion },
    inspectExisting: vi.fn(async () => [
      { id: 'old-object', path: '/a0', size: 1 }
    ])
  })
  const reviewed = await f.engine.setCollisionVersionAdds(f.plan, f.target, [
    { path: '/a0', observedIds: ['old-object'] }
  ])
  const results = await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(results[0]?.item.outcome).toEqual({ kind: OUTCOME.unknown })
  expect(results[0]?.item.retryable).toBe(false)
  await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(addVersion).toHaveBeenCalledOnce()
  const saved = (await readStoredCheckpoint(f.storage, reviewed.id))!
    .plan as ByteTransferPlan
  await expect(
    f.engine.setCollisionVersionAdds(saved, f.target, [
      { path: '/a0', observedIds: ['old-object'] }
    ])
  ).rejects.toThrow(/prior outcome or write attempt/i)
})

it('persists an explicit conditional replacement and uses only its reviewed destination capability', async () => {
  const f = await fixture()
  const replacement = {
    observeCurrent: vi.fn(async () => ({
      id: 'old-object',
      token: 'current-v1'
    })),
    replaceIfCurrent: vi.fn(async (path: string) => ({
      success: true,
      path,
      objectId: 'new-object'
    }))
  }
  Object.assign(f.target, {
    replacement,
    inspectExisting: vi.fn(async () => [
      { id: 'old-object', path: '/a0', size: 1 }
    ])
  })
  const reviewed = await f.engine.setCollisionReplacements(f.plan, f.target, [
    { path: '/a0', observedId: 'old-object' }
  ])
  expect(reviewed.items[0]?.selection.conflict).toEqual({
    action: 'replace-if-current',
    observedId: 'old-object',
    expectedToken: 'current-v1'
  })
  expect((await readStoredCheckpoint(f.storage, reviewed.id))?.version).toBe(0)
  await expect(
    f.engine.executeBytes(f.plan, f.source, f.target)
  ).rejects.toThrow(/saved transfer changed/i)
  const results = await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(results[0]?.success).toBe(true)
  expect(replacement.replaceIfCurrent).toHaveBeenCalledOnce()
  expect(replacement.replaceIfCurrent).toHaveBeenCalledWith(
    '/a0',
    'current-v1',
    expect.anything(),
    expect.anything()
  )
  expect(f.target.writeFile).not.toHaveBeenCalled()
})

it('does not silently refresh an earlier reviewed target when adding another choice', async () => {
  const f = await fixture(2)
  const replacement = {
    observeCurrent: vi
      .fn()
      .mockResolvedValueOnce({ id: 'old-a0', token: 'current-v1' })
      .mockResolvedValueOnce({ id: 'old-a1', token: 'current-v2' }),
    replaceIfCurrent: vi.fn()
  }
  Object.assign(f.target, {
    replacement,
    inspectExisting: vi.fn(async () => [])
  })
  const first = await f.engine.setCollisionReplacements(f.plan, f.target, [
    { path: '/a0', observedId: 'old-a0' }
  ])
  const second = await f.engine.setCollisionReplacements(first, f.target, [
    { path: '/a0', observedId: 'old-a0' },
    { path: '/a1', observedId: 'old-a1' }
  ])
  expect(
    second.items.map((item) =>
      item.selection.conflict?.action === 'replace-if-current'
        ? item.selection.conflict.expectedToken
        : undefined
    )
  ).toEqual(['current-v1', 'current-v2'])
  expect(replacement.observeCurrent).toHaveBeenCalledTimes(2)
})

it('requires undoing a reviewed replacement before a skip and never writes the skipped path', async () => {
  const f = await fixture()
  const replacement = {
    observeCurrent: vi.fn(async () => ({
      id: 'old-object',
      token: 'current-v1'
    })),
    replaceIfCurrent: vi.fn()
  }
  Object.assign(f.target, {
    replacement,
    inspectExisting: vi.fn(async () => [
      { id: 'old-object', path: '/a0', size: 1 }
    ])
  })
  const reviewed = await f.engine.setCollisionReplacements(f.plan, f.target, [
    { path: '/a0', observedId: 'old-object' }
  ])
  await expect(f.engine.setCollisionSkips(reviewed, ['/a0'])).rejects.toThrow(
    /clear the reviewed conflict choice/i
  )
  const cleared = await f.engine.setCollisionReplacements(
    reviewed,
    f.target,
    []
  )
  expect(cleared.items[0]?.selection.conflict).toBeUndefined()
  const skipped = await f.engine.setCollisionSkips(cleared, ['/a0'])
  await f.engine.executeBytes(skipped, f.source, f.target)
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(replacement.replaceIfCurrent).not.toHaveBeenCalled()
  expect(f.target.writeFile).not.toHaveBeenCalled()
})

it('does not approve a changed version hidden by a stale destination inventory', async () => {
  const f = await fixture()
  const replacement = {
    observeCurrent: vi.fn(async () => ({
      id: 'new-object',
      token: 'current-v2'
    })),
    replaceIfCurrent: vi.fn()
  }
  Object.assign(f.target, {
    replacement,
    inspectExisting: vi.fn(async () => [
      { id: 'old-object', path: '/a0', size: 1 }
    ])
  })
  await expect(
    f.engine.setCollisionReplacements(f.plan, f.target, [
      { path: '/a0', observedId: 'old-object' }
    ])
  ).rejects.toThrow(/version changed/i)
  expect((await readStoredCheckpoint(f.storage, f.plan.id))?.version).toBe(0)
  expect(replacement.replaceIfCurrent).not.toHaveBeenCalled()
})

it('rejects replacement without a destination capability or for an attempted file', async () => {
  const f = await fixture()
  await expect(
    f.engine.setCollisionReplacements(f.plan, f.target, [
      { path: '/a0', observedId: 'old-object' }
    ])
  ).rejects.toThrow(/replacement unavailable/i)
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.target.writeFile).not.toHaveBeenCalled()
})

it('cannot turn an uncertain prior write into a reviewed replacement', async () => {
  const f = await fixture()
  f.target.inspectExisting = vi.fn(async () => [])
  f.target.writeFile = vi.fn(async (path) => ({
    success: false,
    path,
    error: 'Reply lost'
  }))
  await f.engine.executeBytes(f.plan, f.source, f.target)
  const saved = (await readStoredCheckpoint(f.storage, f.plan.id))!
    .plan as ByteTransferPlan
  Object.assign(f.target, {
    replacement: {
      observeCurrent: vi.fn(async () => ({
        id: 'old-object',
        token: 'current-v1'
      })),
      replaceIfCurrent: vi.fn()
    }
  })
  await expect(
    f.engine.setCollisionReplacements(saved, f.target, [
      { path: '/a0', observedId: 'old-object' }
    ])
  ).rejects.toThrow(/prior outcome or write attempt/i)
  expect(f.target.writeFile).toHaveBeenCalledOnce()
})

it('requires fresh review when the replacement target changes before reading source bytes', async () => {
  const f = await fixture()
  const replacement = {
    observeCurrent: vi
      .fn()
      .mockResolvedValueOnce({ id: 'old-object', token: 'current-v1' })
      .mockResolvedValueOnce({ id: 'new-object', token: 'current-v2' }),
    replaceIfCurrent: vi.fn()
  }
  Object.assign(f.target, {
    replacement,
    inspectExisting: vi.fn(async () => [
      { id: 'old-object', path: '/a0', size: 1 }
    ])
  })
  const reviewed = await f.engine.setCollisionReplacements(f.plan, f.target, [
    { path: '/a0', observedId: 'old-object' }
  ])
  const results = await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(results[0]?.item.outcome).toEqual({
    kind: OUTCOME.knownNotCommitted,
    reason: NOT_COMMITTED.freshReviewRequired
  })
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(replacement.replaceIfCurrent).not.toHaveBeenCalled()
  replacement.observeCurrent.mockResolvedValueOnce({
    id: 'new-object',
    token: 'current-v2'
  })
  const updated = await f.engine.setCollisionReplacements(
    (await readStoredCheckpoint(f.storage, reviewed.id))!
      .plan as ByteTransferPlan,
    f.target,
    [{ path: '/a0', observedId: 'new-object' }]
  )
  expect(updated.items[0]?.selection.conflict).toEqual({
    action: 'replace-if-current',
    observedId: 'new-object',
    expectedToken: 'current-v2'
  })
  expect(updated.items[0]?.state).toBe('pending')
})

it('never retries a replacement whose write outcome is uncertain', async () => {
  const f = await fixture()
  const replacement = {
    observeCurrent: vi.fn(async () => ({
      id: 'old-object',
      token: 'current-v1'
    })),
    replaceIfCurrent: vi.fn(async (path: string) => ({
      success: false,
      path,
      retryable: true,
      error: 'Reply lost'
    }))
  }
  Object.assign(f.target, {
    replacement,
    inspectExisting: vi.fn(async () => [
      { id: 'old-object', path: '/a0', size: 1 }
    ])
  })
  const reviewed = await f.engine.setCollisionReplacements(f.plan, f.target, [
    { path: '/a0', observedId: 'old-object' }
  ])
  const results = await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(results[0]?.item.outcome).toEqual({ kind: OUTCOME.unknown })
  expect(results[0]?.item.retryable).toBe(false)
  expect(replacement.replaceIfCurrent).toHaveBeenCalledOnce()
  await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(replacement.replaceIfCurrent).toHaveBeenCalledOnce()
})

it('does not retry a known-not-committed conditional replacement without fresh review', async () => {
  const f = await fixture()
  const replacement = {
    observeCurrent: vi.fn(async () => ({
      id: 'old-object',
      token: 'current-v1'
    })),
    replaceIfCurrent: vi.fn(async (path: string) => ({
      success: false,
      path,
      effect: 'not-committed' as const,
      retryable: true,
      error: 'Compare failed'
    }))
  }
  Object.assign(f.target, {
    replacement,
    inspectExisting: vi.fn(async () => [
      { id: 'old-object', path: '/a0', size: 1 }
    ])
  })
  const reviewed = await f.engine.setCollisionReplacements(f.plan, f.target, [
    { path: '/a0', observedId: 'old-object' }
  ])
  const results = await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(results[0]?.item.outcome).toEqual({
    kind: OUTCOME.knownNotCommitted,
    reason: NOT_COMMITTED.destinationRejected
  })
  expect(results[0]?.item.retryable).toBe(false)
  expect(replacement.replaceIfCurrent).toHaveBeenCalledOnce()
})

it('can explicitly skip a pre-write conflict on resume without retrying it', async () => {
  const f = await fixture(2)
  f.target.inspectExisting = vi.fn(async (paths: readonly string[]) =>
    paths[0] === '/a0' ? [{ id: 'remote', path: '/a0', size: 10 }] : []
  )
  await f.engine.executeBytes(f.plan, f.source, f.target)
  const saved = await readStoredCheckpoint(f.storage, f.plan.id)
  expect(saved?.plan.items[0]?.outcome).toEqual({
    kind: OUTCOME.knownNotCommitted,
    reason: NOT_COMMITTED.freshReviewRequired
  })
  const reviewed = await f.engine.setCollisionSkips(
    saved!.plan as ByteTransferPlan,
    ['/a0']
  )
  expect(reviewed.items[0]?.state).toBe('skipped')
  expect(
    (await readStoredCheckpoint(f.storage, f.plan.id))?.plan.items[0]?.outcome
  ).toEqual({
    kind: OUTCOME.knownNotCommitted,
    reason: NOT_COMMITTED.collisionSkipped
  })
  await f.engine.executeBytes(reviewed, f.source, f.target)
  expect(f.target.writeFile).toHaveBeenCalledTimes(1)
})

it('refuses to skip any item that already has an uncertain write', async () => {
  const f = await fixture(2)
  f.target.inspectExisting = vi.fn(async () => [])
  vi.mocked(f.target.writeFile).mockResolvedValueOnce({
    success: false,
    path: '/a0',
    effect: 'unknown'
  })
  await f.engine.executeBytes(f.plan, f.source, f.target)
  const saved = await readStoredCheckpoint(f.storage, f.plan.id)
  await expect(
    f.engine.setCollisionSkips(saved!.plan as ByteTransferPlan, ['/a0'])
  ).rejects.toThrow('prior outcome')
})

it('rechecks each destination path before reading bytes and blocks newly observed files', async () => {
  const f = await fixture(2)
  const inspect = vi.fn(async (paths: readonly string[]) =>
    paths[0] === '/a1' ? [{ id: 'remote-object', path: '/a1', size: 20 }] : []
  )
  f.target.inspectExisting = inspect
  const results = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(inspect.mock.calls.map(([paths]) => paths)).toEqual([['/a0'], ['/a1']])
  expect(f.source.readFile).toHaveBeenCalledTimes(1)
  expect(f.target.writeFile).toHaveBeenCalledTimes(1)
  expect(results[1]?.item.outcome).toEqual({
    kind: OUTCOME.knownNotCommitted,
    reason: NOT_COMMITTED.freshReviewRequired
  })
  expect(results[1]?.item.error).toMatch(/already exists|destination/i)
  const saved = await readStoredCheckpoint(f.storage, f.plan.id)
  expect(saved?.plan.items[1]?.attemptId).toBeUndefined()
})

it('never treats a later empty inventory as proof an uncertain write can be retried', async () => {
  const f = await fixture()
  const inspect = vi.fn(async () => [])
  f.target.inspectExisting = inspect
  vi.mocked(f.target.writeFile).mockResolvedValueOnce({
    success: false,
    path: '/a0',
    error: 'Reply lost',
    effect: 'unknown'
  })
  const first = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(first[0]?.item.outcome).toEqual({ kind: OUTCOME.unknown })
  const second = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(second[0]?.item.outcome).toEqual({ kind: OUTCOME.unknown })
  expect(f.target.writeFile).toHaveBeenCalledTimes(1)
  expect(inspect).toHaveBeenCalledTimes(1)
})

it('does not begin a write when destination inventory fails', async () => {
  const f = await fixture()
  f.target.inspectExisting = vi.fn(async () => {
    throw new Error('Inventory unavailable')
  })
  const result = await f.engine.executeBytes(f.plan, f.source, f.target)
  expect(result[0]?.item.outcome).toEqual({
    kind: OUTCOME.knownNotCommitted,
    reason: NOT_COMMITTED.freshReviewRequired
  })
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.target.writeFile).not.toHaveBeenCalled()
})

it('refuses a conflict choice for a path the plan does not hold', async () => {
  const f = await fixture()
  // The check is one set membership per choice now; it still has to refuse a path
  // that is not in the review, or a press would decide a file nobody saw.
  await expect(
    f.engine.setCollisionSkips(f.plan, ['/not-reviewed'])
  ).rejects.toThrow(/invalid collision skip selection/i)
  await expect(
    f.engine.setCollisionReplacements(f.plan, f.target, [
      { path: '/not-reviewed', observedId: 'observed' }
    ])
  ).rejects.toThrow(/invalid collision replacement selection/i)
  await expect(
    f.engine.setCollisionVersionAdds(f.plan, f.target, [
      { path: '/not-reviewed', observedIds: ['observed'] }
    ])
  ).rejects.toThrow(/invalid version addition selection/i)
  await expect(
    f.engine.setCollisionOverwrites(f.plan, f.target, [
      { path: '/not-reviewed', observedId: 'observed' }
    ])
  ).rejects.toThrow(/invalid collision overwrite selection/i)
})
