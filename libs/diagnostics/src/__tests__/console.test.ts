import { afterEach, describe, expect, it, vi } from 'vitest'
import { getLogger, resetSync } from '@logtape/logtape'
import { configureDiagnostics, forgetDiagnostics } from '../configure'

afterEach(() => {
  resetSync()
  forgetDiagnostics()
  vi.restoreAllMocks()
})

/** Everything the console sink wrote, whatever method it chose per level. */
function writes() {
  const seen: string[] = []
  for (const method of ['debug', 'info', 'log', 'warn', 'error'] as const)
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      seen.push(args.map((arg) => String(arg)).join(' '))
    })
  return seen
}

/**
 * Nothing is held back until something breaks: somebody who typed `?log=debug` is
 * watching the screen and waiting for the next line, so an allowed record prints as
 * it arrives.
 */
describe('a spec that asks for detail', () => {
  it('prints as it goes, without waiting for a warning', () => {
    const seen = writes()
    configureDiagnostics({ spec: 'debug' })
    getLogger(['sozos', 'sia']).debug('looking for the provider')
    expect(seen.join('\n')).toContain('looking for the provider')
  })

  it('prints what the spec enabled and nothing else', () => {
    const seen = writes()
    configureDiagnostics({ spec: 'warning' })
    getLogger(['sozos', 'sia']).debug('looking for the provider')
    getLogger(['sozos', 'sia']).warning('the provider refused')
    expect(seen.join('\n')).toContain('the provider refused')
    expect(seen.join('\n')).not.toContain('looking for the provider')
  })

  it('prints detail in a subtree that asked for it', () => {
    const seen = writes()
    configureDiagnostics({ spec: 'sozos.sia=debug' })
    getLogger(['sozos', 'sia']).debug('the destination is asking')
    expect(seen.join('\n')).toContain('the destination is asking')
  })
})

/**
 * The one sink a person reads while it leaks. A key logged at the level the spec
 * enabled is on its way to devtools, and nothing between the logger and the screen
 * knows what a key looks like: only `suspect()` does.
 */
describe('a secret named before the record was logged', () => {
  it('reaches the console as a marker, never as the value', () => {
    const seen = writes()
    const appKey =
      'ac38d91cfb250d50820a0c658628662b8c2dcfc6a5f3fe4d5755eb0a7b67eeac'
    const diagnostics = configureDiagnostics({ spec: 'sozos=debug' })
    diagnostics.suspect(appKey)
    getLogger(['sozos', 'sia', 'access']).debug(`storing the app key ${appKey}`)

    const printed = seen.join('\n')
    // The record got through, so the assertions below are about redaction rather
    // than about the level filter hiding the line as well as the secret.
    expect(printed).toContain('storing the app key')
    expect(printed).toContain('[redacted]')
    expect(printed).not.toContain(appKey)
  })
})

/**
 * A record belongs to one line. A logger whose ancestor also names the same sinks
 * would print every warning twice, which reads as two faults.
 */
it('prints one record once when a subtree asked for it', () => {
  const seen = writes()
  configureDiagnostics({ spec: 'sozos.persist=debug' })
  getLogger(['sozos', 'persist']).warning('saved import cannot be read')
  expect(seen).toHaveLength(1)
})
