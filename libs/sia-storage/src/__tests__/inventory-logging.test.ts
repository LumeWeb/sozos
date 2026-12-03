// A listing that comes back empty has three different causes, and the panel says
// the same sentence for all of them.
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
          kind: 'file',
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
  }, 1)
  const first = scanner.refresh()
  const joined = scanner.refresh()
  release()
  // The scan under way answers both callers: neither is refused, and neither
  // reports a write it never attempted.
  const [one, two] = await Promise.all([first, joined])
  expect(two).toBe(one)

  const busy = logs.filter({ level: 'debug' })
  expect(busy).toHaveLength(1)
  expect(busy[0]?.message.join('')).toContain('while one was running')
})
