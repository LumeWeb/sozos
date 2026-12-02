// A destination that cannot answer is not the same destination as one that
// answered "nothing".
import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder, type LogRecorder } from '@logtape/testing/recorder'
import { afterEach, expect, it } from 'vitest'
import { SiaStorageWriter } from '../index'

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

it('records the capability a destination was missing, not only that it refused', async () => {
  const logs = collect()
  const writer = new SiaStorageWriter()

  await expect(writer.describe()).rejects.toThrow(
    /connection couldn’t be verified/
  )
  await expect(writer.inspectExisting(['/a'])).rejects.toThrow(
    /couldn’t check files already in Sia Storage/
  )

  expect(logs.records.map((record) => record.level)).toEqual([
    'warning',
    'warning'
  ])
  logs.assertLogged({
    category: 'sozos.sia.storage',
    level: 'warning',
    properties: { capability: 'describe' }
  })
  logs.assertLogged({
    category: 'sozos.sia.storage',
    level: 'warning',
    properties: { capability: 'inspectExisting', paths: 1 }
  })
})
