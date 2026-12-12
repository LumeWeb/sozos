// What a stopped or finished import says about itself, beyond the sentence a
// person reads on the screen.
import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
import { NOT_COMMITTED, OUTCOME, ExecutionStatus } from '@sozos/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import { fixture } from './test-fixture'

function collect() {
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

it('records which file stopped the run and which decision it could not make', async () => {
  const logs = collect()
  const f = await fixture()
  const file = f.plan.items[0]!.selection.file
  vi.mocked(f.source.getMetadata).mockResolvedValue({
    ...file,
    modifiedTime: (file.modifiedTime ?? 0) + 1
  })

  const results = await f.engine.executeBytes(f.plan, f.source, f.target)

  expect(results[0]?.item.outcome).toEqual({
    kind: OUTCOME.knownNotCommitted,
    reason: NOT_COMMITTED.freshReviewRequired
  })
  // Why it stopped, then what the run had done by then.
  expect(logs.records.map((record) => record.level)).toEqual([
    'warning',
    'info'
  ])
  logs.assertLogged({
    category: 'sozos.transfer',
    level: 'warning',
    message: /\/a0/,
    properties: {
      plan: f.plan.id,
      path: '/a0',
      reason: NOT_COMMITTED.freshReviewRequired,
      retryable: false
    }
  })
  logs.assertLogged({
    category: 'sozos.transfer',
    level: 'info',
    properties: { committed: 0, total: 1 }
  })
  expect(f.source.readFile).not.toHaveBeenCalled()
})

it('records one line for a finished run, with what it did', async () => {
  const logs = collect()
  const f = await fixture(2)

  await f.engine.executeBytes(f.plan, f.source, f.target)

  expect(logs.records).toHaveLength(1)
  logs.assertLogged({
    category: 'sozos.transfer',
    level: 'info',
    properties: {
      plan: f.plan.id,
      status: ExecutionStatus.Completed,
      committed: 2,
      failed: 0,
      total: 2
    }
  })
})

it('records a completed import that could not be recorded as completed', async () => {
  const logs = collect()
  const f = await fixture()
  const write = f.storage.setItem.bind(f.storage)
  vi.spyOn(f.storage, 'setItem').mockImplementation(async (key, value) => {
    if (
      String(key).startsWith('transfer:') &&
      (value as { status?: string }).status === ExecutionStatus.Completed
    )
      throw new Error('quota exceeded')
    return write(key, value)
  })

  await expect(
    f.engine.executeBytes(f.plan, f.source, f.target)
  ).rejects.toThrow(/Final status persistence failed/)

  expect(logs.records).toHaveLength(1)
  logs.assertLogged({
    category: 'sozos.transfer',
    level: 'error',
    message: /quota exceeded/,
    properties: { plan: f.plan.id }
  })
})

it('says which block stopped the run when a write settles uncertain', async () => {
  const logs = collect()
  const f = await fixture(3)
  vi.mocked(f.target.writeFile).mockImplementation(async (path: string) => {
    if (path === '/a1') throw new Error('reply lost after write')
    return { success: true as const, path, objectId: `object:${path}` }
  })

  await f.engine.executeBytes(f.plan, f.source, f.target)

  // The files after it were never attempted, and this line is the only account of
  // why: an uncertain commit is not something anyone can reconstruct afterwards.
  logs.assertLogged({
    category: 'sozos.transfer',
    level: 'warning',
    message: /halted on an uncertain block/,
    properties: { path: '/a1', files: 1, message: 'reply lost after write' }
  })
})
