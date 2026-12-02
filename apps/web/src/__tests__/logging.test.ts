import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder, type LogRecorder } from '@logtape/testing/recorder'
import { afterEach, describe, it } from 'vitest'
import { failureHandlers } from '@/logging'

function collect(): LogRecorder {
  const recorder = createLogRecorder()
  configureSync({
    sinks: { recorder: recorder.sink },
    loggers: [
      { category: ['sozos'], lowestLevel: 'debug', sinks: ['recorder'] }
    ]
  })
  return recorder
}

afterEach(() => {
  resetSync()
})

describe('failures that reach nothing else', () => {
  it('records an error event with the file it came from', () => {
    const logs = collect()
    failureHandlers().error({
      message: 'the shard worker died',
      filename: 'main.js',
      lineno: 41
    })
    logs.assertLogged({
      category: 'sozos.app',
      level: 'error',
      message: /the shard worker died/,
      properties: { source: 'main.js:41' }
    })
  })

  it('records a rejection as its name and message, not its object', () => {
    const logs = collect()
    failureHandlers().rejection({
      reason: new TypeError('x is not a function')
    })
    logs.assertLogged({
      category: 'sozos.app',
      level: 'error',
      message: /TypeError: x is not a function/
    })
  })

  it('records a policy violation, which is the one that hides for fifteen seconds', () => {
    const logs = collect()
    failureHandlers().policy({
      effectiveDirective: 'script-src',
      blockedURI: 'wasm-eval'
    })
    logs.assertLogged({
      category: 'sozos.app',
      level: 'error',
      message: /CSP blocked/,
      properties: { directive: 'script-src' }
    })
  })
})
