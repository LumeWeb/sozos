import { configureSync, resetSync, type LogRecord } from '@logtape/logtape'
import { afterEach, describe, expect, it } from 'vitest'
import { failureHandlers } from '@/logging'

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

const said = (records: LogRecord[]) =>
  records.map((record) => String(record.message.join(''))).join('\n')

describe('failures that reach nothing else', () => {
  it('records an error event with the file it came from', () => {
    const records = collect()
    failureHandlers().error({
      message: 'the shard worker died',
      filename: 'main.js',
      lineno: 41
    })
    expect(said(records)).toContain('the shard worker died')
    expect(records[0]?.level).toBe('error')
    expect(records[0]?.properties).toMatchObject({ source: 'main.js:41' })
  })

  it('records a rejection as its name and message, not its object', () => {
    const records = collect()
    failureHandlers().rejection({
      reason: new TypeError('x is not a function')
    })
    expect(said(records)).toContain('TypeError: x is not a function')
  })

  it('records a policy violation, which is the one that hides for fifteen seconds', () => {
    const records = collect()
    failureHandlers().policy({
      effectiveDirective: 'script-src',
      blockedURI: 'wasm-eval'
    })
    expect(said(records)).toContain('CSP blocked wasm-eval')
    expect(records[0]?.properties).toMatchObject({ directive: 'script-src' })
  })
})
