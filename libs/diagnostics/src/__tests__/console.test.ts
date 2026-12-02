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
 * The trail is a production posture, not a rule: somebody who typed `?log=debug` is
 * watching the screen and waiting for the next line.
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

  it('prints detail in a subtree that asked for it, through the trail elsewhere', () => {
    const seen = writes()
    configureDiagnostics({ spec: 'sozos.sia=debug' })
    getLogger(['sozos', 'sia']).debug('the destination is asking')
    expect(seen.join('\n')).toContain('the destination is asking')
  })
})
