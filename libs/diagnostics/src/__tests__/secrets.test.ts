import { getLogger, resetSync } from '@logtape/logtape'
import { afterEach, describe, expect, it } from 'vitest'
import { configureDiagnostics, forgetDiagnostics } from '../configure'
import { diagnosticsText } from '../export'

afterEach(() => {
  resetSync()
  forgetDiagnostics()
})

/**
 * The only test that matters more than the rest: a report is a file a person may
 * hand to somebody else, and the app holds credentials next to the things it logs.
 */
describe('a report', () => {
  it('never carries the phrase, the key or a signature, even when they were logged', () => {
    const diagnostics = configureDiagnostics({
      spec: 'sozos=debug',
      console: false
    })

    getLogger(['sozos', 'sia', 'access']).warning('registration refused', {
      phrase: 'quiet lemon basket',
      appKey:
        'ac38d91cfb250d50820a0c658628662b8c2dcfc6a5f3fe4d5755eb0a7b67eeac',
      cause: new Error('POST /register?sv=0.1&sc=ab12cd&ss=ef34gh was refused'),
      header: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'
    })

    const text = diagnosticsText(
      diagnostics.records(),
      { app: { version: '0.0.0', build: 'test' } },
      {}
    )

    expect(text).toContain('registration refused')
    expect(text).toContain('"build":"test"')
    for (const secret of [
      'quiet lemon basket',
      'ac38d91cfb250d50820a0c658628662b8c2dcfc6a5f3fe4d5755eb0a7b67eeac',
      'ab12cd',
      'ef34gh',
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'
    ])
      expect(text).not.toContain(secret)
  })

  it('keeps the sentence that says what happened', () => {
    const diagnostics = configureDiagnostics({
      spec: 'sozos=debug',
      console: false
    })
    getLogger(['sozos', 'sia', 'access']).warning(
      'registration refused: the provider said 403 Forbidden'
    )
    expect(diagnosticsText(diagnostics.records())).toContain(
      'registration refused: the provider said 403 Forbidden'
    )
  })
})
