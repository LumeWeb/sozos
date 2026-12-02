import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder, type LogRecorder } from '@logtape/testing/recorder'
import { afterEach, describe, expect, it } from 'vitest'
import {
  logConnectionFailed,
  logConnectionRefused,
  logConnectionStarted,
  logConnectionSucceeded
} from '@/lib/connection-log'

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

describe('a drive connection, as the panel saw it', () => {
  it('records the click and the outcome at the level each deserves', () => {
    const logs = collect()
    logConnectionStarted('dropbox')
    logConnectionSucceeded('dropbox')
    logConnectionFailed('dropbox', 'Dropbox authorization was denied or failed')

    expect(logs.records.map((record) => record.level)).toEqual([
      'info',
      'info',
      'warning'
    ])
    logs.assertLogged({
      category: 'sozos.app.ui',
      level: 'warning',
      message: /did not connect: 'Dropbox authorization was denied or failed'/,
      properties: { provider: 'dropbox' }
    })
  })

  it('records a build that cannot sign in at all before it tries', () => {
    const logs = collect()
    logConnectionRefused(
      'google-drive',
      'This build was made without VITE_GOOGLE_CLIENT_ID'
    )
    logs.assertLogged({
      category: 'sozos.app.ui',
      level: 'warning',
      message: /VITE_GOOGLE_CLIENT_ID/
    })
  })
})
