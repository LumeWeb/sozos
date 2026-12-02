import { configureSync, resetSync, type LogRecord } from '@logtape/logtape'
import { afterEach, describe, expect, it } from 'vitest'
import {
  logConnectionFailed,
  logConnectionRefused,
  logConnectionStarted,
  logConnectionSucceeded
} from '@/lib/connection-log'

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

describe('a drive connection, as the panel saw it', () => {
  it('records the click and the outcome at the level each deserves', () => {
    const records = collect()
    logConnectionStarted('dropbox')
    logConnectionSucceeded('dropbox')
    logConnectionFailed('dropbox', 'Dropbox authorization was denied or failed')

    expect(records.map((record) => record.level)).toEqual([
      'info',
      'info',
      'warning'
    ])
    expect(records[2]?.category.join('.')).toBe('sozos.app.ui')
    expect(String(records[2]?.message.join(''))).toContain('denied or failed')
  })

  it('records a build that cannot sign in at all before it tries', () => {
    const records = collect()
    logConnectionRefused(
      'google-drive',
      'This build was made without VITE_GOOGLE_CLIENT_ID'
    )
    expect(records[0]?.level).toBe('warning')
    expect(String(records[0]?.message.join(''))).toContain(
      'VITE_GOOGLE_CLIENT_ID'
    )
  })
})
