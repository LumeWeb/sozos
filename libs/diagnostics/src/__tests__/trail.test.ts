import { getLogger, resetSync } from '@logtape/logtape'
import { afterEach, describe, expect, it } from 'vitest'
import { configureDiagnostics, forgetDiagnostics } from '../configure'

afterEach(() => {
  resetSync()
  forgetDiagnostics()
  if (original) globalThis.console = original
})

const original = globalThis.console

/** Records what the console sink would have printed, and how loudly. */
function captured(): string[] {
  const printed: string[] = []
  const write = (level: string) => (text: string) =>
    printed.push(`${level}: ${text}`)
  globalThis.console = {
    trace: write('trace'),
    debug: write('debug'),
    info: write('info'),
    log: write('log'),
    warn: write('warn'),
    error: write('error')
  } as unknown as Console
  return printed
}

/**
 * The console shows what the spec enabled, and nothing else — except for the trail
 * that led to a warning, which is only worth reading if it is already there when
 * the warning happens.
 */
describe('the console trail', () => {
  it('prints the debug records that led to a warning', () => {
    const printed = captured()
    configureDiagnostics({ spec: 'sozos=debug' })
    const sia = getLogger(['sozos', 'sia', 'access'])
    sia.debug('asked the indexer')
    expect(printed).toEqual([])
    sia.warning('the indexer refused')
    expect(printed.join('\n')).toContain('asked the indexer')
    expect(printed.join('\n')).toContain('the indexer refused')
  })

  it('prints nothing for a quiet session', () => {
    const printed = captured()
    configureDiagnostics({ spec: 'sozos=debug' })
    getLogger(['sozos', 'sia']).debug('a normal day')
    expect(printed).toEqual([])
  })

  it('lets a later record through instead of buffering it again', () => {
    const printed = captured()
    configureDiagnostics({ spec: 'sozos=debug' })
    const sia = getLogger(['sozos', 'sia'])
    sia.warning('first')
    sia.debug('after the trigger')
    expect(printed.join('\n')).toContain('after the trigger')
  })
})
