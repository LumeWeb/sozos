// A listing that comes back empty has three different causes, and the panel says
// the same sentence for all of them.
import { SelectionKind } from '@sozos/contracts'
import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder, type LogRecorder } from '@logtape/testing/recorder'
import { afterEach, expect, it, vi } from 'vitest'
import { createSiaInventoryScanner } from '../inventory'
import type { SiaEventSummary } from '../inventory'

function collect(): LogRecorder {
  const logs = createLogRecorder()
  configureSync({
    sinks: { logs: logs.sink },
    loggers: [
      { category: ['logtape', 'meta'], sinks: [] },
      { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
    ]
  })
  return logs
}

afterEach(() => {
  resetSync()
})

/** A live version at a folder, as the SDK reports one. */
const live = (objectId: string, directory: string): SiaEventSummary =>
  ({
    id: objectId,
    updatedAt: new Date(2000),
    deleted: false,
    object: {
      metadata: new TextEncoder().encode(
        JSON.stringify({
          version: 1,
          kind: SelectionKind.File,
          id: `version-${objectId}`,
          directory,
          name: 'a.mp4',
          size: 10,
          hash: 'a'.repeat(64),
          updatedAt: 5,
          trashedAt: null
        })
      ),
      free: vi.fn()
    },
    free: vi.fn()
  }) as unknown as SiaEventSummary

const page = (count: number): SiaEventSummary[] =>
  Array.from(
    { length: count },
    (_, i) =>
      ({
        id: `object-${i}`,
        updatedAt: new Date(1000 + i),
        deleted: true,
        free: vi.fn()
      }) as unknown as SiaEventSummary
  )

it('records one line for a refresh that finished, with what it walked', async () => {
  const logs = collect()
  let call = 0
  const scanner = createSiaInventoryScanner(
    async () =>
      call++ === 0
        ? [live('object-1', '/Photos'), live('object-2', '/Photos')]
        : [],
    2
  )

  await scanner.refresh()

  expect(logs.records).toHaveLength(1)
  logs.assertLogged({
    category: 'sozos.sia.storage',
    level: 'info',
    // Two versions of one file: the count is the files, not the events.
    properties: { pages: 2, events: 2, files: 1 }
  })
})

it('records a cursor that stopped advancing, and what it was on', async () => {
  const logs = collect()
  const stuck: SiaEventSummary[] = page(2)
  const scanner = createSiaInventoryScanner(async () => stuck, 2)

  await expect(scanner.refresh()).rejects.toThrow(/cursor did not advance/i)

  logs.assertLogged({
    category: 'sozos.sia.storage',
    level: 'warning',
    message: /object-1/,
    properties: { pages: 2 }
  })
})

it('records the page limit that ended a scan early', async () => {
  const logs = collect()
  let call = 0
  const scanner = createSiaInventoryScanner(
    async () =>
      page(2).map((event, i) => ({ ...event, id: `o${call++}-${i}` })),
    2,
    2
  )

  await expect(scanner.refresh()).rejects.toThrow(/limit reached/i)

  logs.assertLogged({
    category: 'sozos.sia.storage',
    level: 'warning',
    properties: { pages: 2, limit: 2 }
  })
})

it('records a refresh asked for while one is already running', async () => {
  const logs = collect()
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let call = 0
  const scanner = createSiaInventoryScanner(async () => {
    await held
    return call++ === 0 ? page(1) : page(0)
  }, 2)
  const first = scanner.refresh()
  const joined = scanner.refresh()
  release()
  // Neither caller is refused, and the second asks again after the first, so its
  // answer is never older than its question.
  const [one, two] = await Promise.all([first, joined])
  expect(one).toEqual(two)
  // Both callers were answered by the one scan, so a burst of questions costs one
  // walk of the destination's record rather than one per caller.
  expect(call).toBe(1)

  const busy = logs.filter({ level: 'debug' })
  expect(busy).toHaveLength(1)
  expect(busy[0]?.message.join('')).toContain('while one was running')
})

it('scans again after a reader that threw before it could wait', async () => {
  // The SDK's ports throw synchronously rather than reject, so the first scan can
  // fail before the scanner has recorded that it was running: a cached rejection
  // would answer every later refresh with the first reader's error.
  let calls = 0
  // Not `async`: the throw lands before the scanner's first await.
  const read = () => {
    calls++
    if (calls === 1) throw new Error('reader refused synchronously')
    return Promise.resolve(page(0))
  }
  const scanner = createSiaInventoryScanner(read, 1)

  await expect(scanner.refresh()).rejects.toThrow(/synchronously/)
  await expect(scanner.refresh()).resolves.toEqual(new Map())
  expect(calls).toBe(2)
})

it('gives a caller that arrives once the queued scan is reading a scan of its own', async () => {
  const gates: (() => void)[] = []
  let reads = 0
  // Not `async` on the call: the throw path is exercised by the test above.
  const read = () => {
    reads++
    return new Promise<ReturnType<typeof page>>((resolve) =>
      gates.push(() => resolve(page(0)))
    )
  }
  const scanner = createSiaInventoryScanner(read, 1)

  const first = scanner.refresh()
  await vi.waitFor(() => expect(gates).toHaveLength(1))
  // The queue already holds nothing to join: this caller starts one of its own,
  // which waits for the scan reading now.
  const second = scanner.refresh()
  const third = scanner.refresh()
  expect(third).toBe(second)
  expect(reads).toBe(1)

  gates.shift()!()
  await vi.waitFor(() => expect(gates).toHaveLength(1))
  gates.shift()!()

  await expect(first).resolves.toEqual(new Map())
  await expect(second).resolves.toEqual(new Map())
  // One scan for the callers who shared, and one for the caller that came later.
  expect(reads).toBe(2)
})
