import { SelectionKind } from '@sozos/contracts'
import { expect, it, vi } from 'vitest'
import {
  createSiaInventoryScanner,
  scanSiaInventory,
  type SiaEventSummary
} from '../inventory'

const bytes = (value: Record<string, unknown>) =>
  new TextEncoder().encode(JSON.stringify(value))
const hash = `sha256:${'a'.repeat(64)}`
function event(
  objectId: string,
  metadata: Record<string, unknown> | null,
  time: number
): SiaEventSummary {
  return {
    id: objectId,
    updatedAt: new Date(time),
    deleted: !metadata,
    ...(metadata
      ? { object: { metadata: bytes(metadata), free: vi.fn() } }
      : {}),
    free: vi.fn()
  }
}
const metadata = (id: string, directory = '/Photos') => ({
  version: 1,
  kind: SelectionKind.File,
  id,
  directory,
  name: 'a.mp4',
  type: 'video/mp4',
  size: 10,
  hash,
  createdAt: 1,
  updatedAt: 5,
  trashedAt: null
})

it('scans all event pages and groups live versions by the app-visible folder and name', async () => {
  const older = event('object-1', metadata('version-1'), 1000)
  const newer = event('object-2', metadata('version-2', 'Photos'), 2000)
  const read = vi.fn(
    async (cursor: { id: string; after: Date } | null, limit: number) => {
      expect(limit).toBe(2)
      if (!cursor) return [older, newer]
      expect(cursor).toEqual({ id: 'object-2', after: new Date(2000) })
      return []
    }
  )
  const inventory = await scanSiaInventory(read, 2)
  expect(inventory.get('/Photos/a.mp4')).toEqual([
    {
      objectId: 'object-1',
      metadataId: 'version-1',
      path: '/Photos/a.mp4',
      hash,
      size: 10,
      updatedAt: 5
    },
    {
      objectId: 'object-2',
      metadataId: 'version-2',
      path: '/Photos/a.mp4',
      hash,
      size: 10,
      updatedAt: 5
    }
  ])
  expect(read).toHaveBeenCalledTimes(2)
  expect(older.object?.free).toHaveBeenCalledOnce()
  expect(older.free).toHaveBeenCalledOnce()
  expect(newer.object?.free).toHaveBeenCalledOnce()
  expect(newer.free).toHaveBeenCalledOnce()
})

it('captures the pagination cursor before freeing native event handles', async () => {
  let freed = false
  const nativeEvent: SiaEventSummary = {
    get id() {
      if (freed) throw new Error('null pointer passed to rust')
      return 'native-object'
    },
    get updatedAt() {
      if (freed) throw new Error('null pointer passed to rust')
      return new Date(1000)
    },
    get deleted() {
      if (freed) throw new Error('null pointer passed to rust')
      return false
    },
    get object() {
      if (freed) throw new Error('null pointer passed to rust')
      return { metadata: bytes(metadata('native-file')), free: vi.fn() }
    },
    free() {
      freed = true
    }
  }
  const read = vi.fn(async () => [nativeEvent])
  const scanner = createSiaInventoryScanner(read, 2)
  expect((await scanner.refresh()).get('/Photos/a.mp4')).toHaveLength(1)
  expect(freed).toBe(true)
  expect(read).toHaveBeenCalledOnce()
})

it('refreshes from the last event cursor without rereading the whole account', async () => {
  const old = event('old', metadata('file-old'), 1000)
  const added = event('added', metadata('file-new'), 2000)
  const deleted = event('old', null, 3000)
  const read = vi.fn(async (cursor: { id: string; after: Date } | null) => {
    if (!cursor) return [old]
    if (cursor.id === 'old' && cursor.after.getTime() === 1000)
      return [old, added]
    if (cursor.id === 'added') return [added, deleted]
    return []
  })
  const scanner = createSiaInventoryScanner(read, 3)
  expect((await scanner.refresh()).get('/Photos/a.mp4')).toHaveLength(1)
  // A commit is what makes the next question a new one: without it this would
  // answer from the scan above and never read the cursor.
  scanner.invalidate()
  expect((await scanner.refresh()).get('/Photos/a.mp4')).toHaveLength(2)
  scanner.invalidate()
  expect((await scanner.refresh()).get('/Photos/a.mp4')).toEqual([
    {
      objectId: 'added',
      metadataId: 'file-new',
      path: '/Photos/a.mp4',
      hash,
      size: 10,
      updatedAt: 5
    }
  ])
  expect(
    read.mock.calls.map(([cursor]) => cursor?.after.getTime() ?? null)
  ).toEqual([null, 1000, 2000])
})

it('answers a run’s questions from one scan until something writes', async () => {
  // A run verifies one file at a time before sending it, and the destination only
  // changes when this session writes: asking again between files is the same
  // question, so it costs nothing.
  const read = vi.fn(async () => [event('a', metadata('file-a'), 1000)])
  const scanner = createSiaInventoryScanner(read, 2)
  const first = await scanner.refresh()
  expect(first.get('/Photos/a.mp4')).toHaveLength(1)
  expect((await scanner.refresh()).get('/Photos/a.mp4')).toHaveLength(1)
  expect((await scanner.refresh()).get('/Photos/a.mp4')).toHaveLength(1)
  expect(read).toHaveBeenCalledOnce()
  // A commit clears the answer, so the next verification reads what was written.
  scanner.invalidate()
  expect((await scanner.refresh()).get('/Photos/a.mp4')).toHaveLength(1)
  expect(read).toHaveBeenCalledTimes(2)
})

it('does not answer a later question from a scan that was reading when a write landed', async () => {
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  const read = vi.fn(async () => {
    await blocked
    return [event('a', metadata('file-a'), 1000)]
  })
  const scanner = createSiaInventoryScanner(read, 2)
  const inFlight = scanner.refresh()
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
  scanner.invalidate()
  release()
  expect((await inFlight).get('/Photos/a.mp4')).toHaveLength(1)
  expect((await scanner.refresh()).get('/Photos/a.mp4')).toHaveLength(1)
  expect(read).toHaveBeenCalledTimes(2)
})

it('still checks the account when it answers from the last scan', async () => {
  const read = vi.fn(async () => [event('a', metadata('file-a'), 1000)])
  const verify = vi.fn(async () => {})
  const scanner = createSiaInventoryScanner(read, 2)
  await scanner.refresh(verify)
  await scanner.refresh(verify)
  expect(verify).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenCalledOnce()
})

it('does not retain inventory from a scan whose account verification failed', async () => {
  const first = event('object-1', metadata('file-1'), 1000)
  const read = vi.fn(async () => [first])
  const scanner = createSiaInventoryScanner(read, 2)
  await expect(
    scanner.refresh(async () => {
      throw new Error('Account changed')
    })
  ).rejects.toThrow('Account changed')
  expect((await scanner.refresh()).get('/Photos/a.mp4')).toHaveLength(1)
  expect(read.mock.calls).toEqual([
    [null, 2],
    [null, 2]
  ])
})

it('removes deleted objects rather than treating them as a current conflict', async () => {
  const created = event('object-1', metadata('version-1'), 1000)
  const other = event('object-2', metadata('version-2'), 1500)
  const deleted = event('object-1', null, 2000)
  const inventory = await scanSiaInventory(
    async (cursor) => (cursor ? [deleted] : [created, other]),
    2
  )
  expect(inventory.get('/Photos/a.mp4')).toEqual([
    {
      objectId: 'object-2',
      metadataId: 'version-2',
      path: '/Photos/a.mp4',
      hash,
      size: 10,
      updatedAt: 5
    }
  ])
})

it('includes zero-byte and legacy-hash files without treating a hash as proof of identical content', async () => {
  const legacy = event(
    'legacy',
    {
      ...metadata('file-legacy'),
      size: 0,
      hash: 'a'.repeat(64),
      directory: undefined
    },
    1000
  )
  const noHash = event(
    'without-hash',
    { ...metadata('file-new'), name: 'new', hash: '' },
    2000
  )
  const inventory = await scanSiaInventory(async () => [legacy, noHash], 3)
  expect(inventory.get('/a.mp4')).toEqual([
    {
      objectId: 'legacy',
      metadataId: 'file-legacy',
      path: '/a.mp4',
      hash,
      size: 0,
      updatedAt: 5
    }
  ])
  expect(inventory.get('/Photos/new')).toEqual([
    {
      objectId: 'without-hash',
      metadataId: 'file-new',
      path: '/Photos/new',
      size: 10,
      updatedAt: 5
    }
  ])
})

it('does not turn thumbnail objects or duplicate pinned objects into extra file versions', async () => {
  const original = event('object-1', metadata('same-id'), 1000)
  const repinned = event('object-2', metadata('same-id'), 1500)
  const thumb = event('thumb', { ...metadata('thumb-id'), kind: 'thumb' }, 2000)
  const inventory = await scanSiaInventory(
    async () => [original, repinned, thumb],
    4
  )
  expect(inventory.get('/Photos/a.mp4')).toEqual([
    {
      objectId: 'object-2',
      metadataId: 'same-id',
      path: '/Photos/a.mp4',
      hash,
      size: 10,
      updatedAt: 5
    }
  ])
})

it('fails closed for unreadable or future file metadata and incomplete pagination', async () => {
  const unknown = event('unknown', { ...metadata('future'), version: 2 }, 1000)
  const unvisited = event('later', metadata('later'), 1001)
  await expect(
    scanSiaInventory(async () => [unknown, unvisited], 3)
  ).rejects.toThrow(/metadata|inventory/i)
  expect(unknown.free).toHaveBeenCalledOnce()
  expect(unvisited.free).toHaveBeenCalledOnce()
  const page = [event('one', metadata('one'), 1000)]
  await expect(scanSiaInventory(async () => page, 1, 1)).rejects.toThrow(
    /incomplete|limit/i
  )
})
