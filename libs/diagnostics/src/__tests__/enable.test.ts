import { getLogger, resetSync, type LogRecord } from '@logtape/logtape'
import { afterEach, describe, expect, it } from 'vitest'
import { configureDiagnostics, forgetDiagnostics } from '../configure'
import { resolveSpec } from '../enable'

afterEach(() => {
  resetSync()
  forgetDiagnostics()
})

const collector = () => {
  const records: LogRecord[] = []
  return { records, sink: (record: LogRecord) => records.push(record) }
}

describe('resolveSpec', () => {
  it('prefers what the URL asked for, and asks for it to be remembered', () => {
    expect(
      resolveSpec({
        search: '?log=sozos.cloud%3Ddebug',
        stored: 'sozos=error',
        fallback: 'info'
      })
    ).toEqual({ spec: 'sozos.cloud=debug', source: 'url', remember: true })
  })

  it('falls back to what a previous session stored', () => {
    expect(
      resolveSpec({ search: '?x=1', stored: 'sozos=debug', fallback: 'info' })
    ).toEqual({
      spec: 'sozos=debug',
      source: 'storage',
      remember: false
    })
  })

  it('uses the build when nobody asked for anything', () => {
    expect(
      resolveSpec({ search: '', stored: null, fallback: 'warning' })
    ).toEqual({
      spec: 'warning',
      source: 'fallback',
      remember: false
    })
  })

  it('treats an empty parameter as not asked', () => {
    expect(resolveSpec({ search: '?log=', stored: 'sozos=info' }).source).toBe(
      'storage'
    )
  })
})

describe('configureDiagnostics', () => {
  it('prints nothing at a level the spec did not ask for', () => {
    const { records, sink } = collector()
    configureDiagnostics({ spec: '', sink, console: false })
    getLogger(['sozos', 'sia']).info('a normal day')
    getLogger(['sozos', 'sia']).warning('a refusal')
    expect(records.map((record) => record.level)).toEqual(['warning'])
  })

  it('raises one subtree without raising its sibling', () => {
    const { records, sink } = collector()
    configureDiagnostics({ spec: 'sozos.cloud=debug', sink, console: false })
    getLogger(['sozos', 'cloud', 'dropbox', 'http']).debug('asked the provider')
    getLogger(['sozos', 'sia', 'access']).debug('quiet, as asked')
    expect(records.map((record) => record.category)).toEqual([
      ['sozos', 'cloud', 'dropbox', 'http']
    ])
  })

  it('silences a subtree the spec turns off', () => {
    const { records, sink } = collector()
    configureDiagnostics({
      spec: 'sozos=debug, sozos.app=off',
      sink,
      console: false
    })
    getLogger(['sozos', 'app', 'ui']).error('silenced on purpose')
    getLogger(['sozos', 'sia']).debug('still here')
    expect(records.map((record) => record.category)).toEqual([['sozos', 'sia']])
  })

  it('holds a worker record in the same window as its own', () => {
    const { records, sink } = collector()
    const diagnostics = configureDiagnostics({
      spec: 'sozos=info',
      sink,
      console: false
    })
    getLogger(['sozos', 'sia']).info('from this thread')
    diagnostics.receive({
      category: ['sozos', 'sia', 'access'],
      level: 'warning',
      message: ['from the worker'],
      properties: {},
      timestamp: Date.now()
    })
    expect(records.map((record) => record.message[0])).toEqual([
      'from this thread',
      'from the worker'
    ])
    expect(diagnostics.records().map((record) => record.message[0])).toEqual([
      'from this thread',
      'from the worker'
    ])
  })
})
