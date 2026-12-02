// What a stopped or finished import says about itself, beyond the sentence a
// person reads on the screen.
import { configureSync, resetSync, type LogRecord } from '@logtape/logtape'
import { NOT_COMMITTED } from '@sozos/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import { fixture } from './test-fixture'

function collect(): LogRecord[] {
  const records: LogRecord[] = []
  configureSync({
    sinks: { collect: (record: LogRecord) => records.push(record) },
    loggers: [
      { category: ['logtape', 'meta'], sinks: [] },
      { category: ['sozos'], lowestLevel: 'debug', sinks: ['collect'] }
    ]
  })
  return records
}

afterEach(() => {
  resetSync()
})

it('records which file stopped the run and which decision it could not make', async () => {
  const records = collect()
  const f = await fixture()
  const file = f.plan.items[0]!.selection.file
  vi.mocked(f.source.getMetadata).mockResolvedValue({
    ...file,
    modifiedTime: (file.modifiedTime ?? 0) + 1
  })

  const results = await f.engine.executeBytes(f.plan, f.source, f.target)

  expect(results[0]?.item.outcome).toEqual({
    kind: 'known-not-committed',
    reason: NOT_COMMITTED.freshReviewRequired
  })
  // Why it stopped, then what the run had done by then.
  expect(records.map((record) => record.level)).toEqual(['warning', 'info'])
  const [record] = records
  expect(record?.category.join('.')).toBe('sozos.transfer')
  expect(String(record?.message.join(''))).toContain('/a0')
  expect(records[1]?.properties).toMatchObject({ committed: 0, total: 1 })
  expect(record?.properties).toMatchObject({
    plan: f.plan.id,
    path: '/a0',
    reason: NOT_COMMITTED.freshReviewRequired,
    retryable: false
  })
  expect(f.source.readFile).not.toHaveBeenCalled()
})

it('records one line for a finished run, with what it did', async () => {
  const records = collect()
  const f = await fixture(2)

  await f.engine.executeBytes(f.plan, f.source, f.target)

  const finished = records.filter(
    (record) => record.category.join('.') === 'sozos.transfer'
  )
  expect(finished).toHaveLength(1)
  expect(finished[0]?.level).toBe('info')
  expect(finished[0]?.properties).toMatchObject({
    plan: f.plan.id,
    status: 'completed',
    committed: 2,
    failed: 0,
    total: 2
  })
})

it('records a completed import that could not be recorded as completed', async () => {
  const records = collect()
  const f = await fixture()
  const write = f.storage.setItem.bind(f.storage)
  vi.spyOn(f.storage, 'setItem').mockImplementation(async (key, value) => {
    if (
      String(key).startsWith('transfer:') &&
      (value as { status?: string }).status === 'completed'
    )
      throw new Error('quota exceeded')
    return write(key, value)
  })

  await expect(
    f.engine.executeBytes(f.plan, f.source, f.target)
  ).rejects.toThrow(/Final status persistence failed/)

  const [record] = records
  expect(record?.level).toBe('error')
  expect(String(record?.message.join(''))).toContain('quota exceeded')
  expect(record?.properties).toMatchObject({ plan: f.plan.id })
})
