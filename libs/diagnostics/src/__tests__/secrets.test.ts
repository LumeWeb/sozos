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

/**
 * The phrase is only known once somebody types it, long after the logger was
 * configured: a report written after that must not carry it either.
 */
describe('a secret remembered after configuration', () => {
  it('never reaches the record window, even in prose', () => {
    const diagnostics = configureDiagnostics({
      spec: 'sozos=debug',
      console: false
    })
    diagnostics.suspect('quiet lemon basket')
    getLogger(['sozos', 'sia', 'access']).warning(
      'registration refused for quiet lemon basket'
    )
    const text = diagnosticsText(
      diagnostics.records(),
      { app: { build: 'test' } },
      {}
    )
    expect(text).toContain('registration refused for')
    expect(text).not.toContain('quiet lemon basket')
  })
})

/**
 * The window and the console trail are filled before the person types a key, and a
 * report is written after. Redacting on the way into a buffer would freeze the
 * knowledge the logger had at that moment, so both are scrubbed on the way out.
 */
describe('a secret learned after the record was logged', () => {
  it('is gone from the window by the time it is read', () => {
    const behind = configureDiagnostics({
      spec: 'sozos=debug',
      sink: () => {},
      console: false
    })
    getLogger(['sozos', 'cloud', 'dropbox']).debug('using key abcd1234efgh5678')
    expect(diagnosticsText(behind.records(), {}, {})).toContain(
      'abcd1234efgh5678'
    )

    behind.suspect('abcd1234efgh5678')

    expect(diagnosticsText(behind.records(), {}, {})).not.toContain(
      'abcd1234efgh5678'
    )
    expect(behind.records()[0]?.message.join('')).toContain('[redacted]')
  })

  it('is gone from a record a worker sent before it was learned', () => {
    const app = configureDiagnostics({
      spec: 'sozos=debug',
      sink: () => {},
      console: false
    })
    app.receive({
      category: ['sozos', 'sia', 'worker'],
      level: 'debug',
      message: ['key abcd1234efgh5678'],
      properties: {},
      timestamp: Date.now()
    } as never)
    app.suspect('abcd1234efgh5678')
    expect(diagnosticsText(app.records(), {}, {})).not.toContain(
      'abcd1234efgh5678'
    )
  })
})

describe('a key the app holds as bytes', () => {
  it('is scrubbed in each spelling a report can print it', () => {
    const bytes = Uint8Array.from([
      0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04
    ])
    const app = configureDiagnostics({
      spec: 'sozos=debug',
      sink: () => {},
      console: false
    })
    app.suspect(bytes)

    const hex = Buffer.from(bytes).toString('hex')
    const base64 = Buffer.from(bytes).toString('base64')
    getLogger(['sozos', 'sia']).debug(
      `hex ${hex} base64 ${base64} latin1 ${Buffer.from(bytes).toString('latin1')}`
    )

    const text = app.records()[0]?.message.join('') ?? ''
    expect(text).not.toContain(hex)
    expect(text).not.toContain(base64)
    expect(text).toContain('[redacted]')
  })

  it('leaves an object alone instead of guessing a spelling for it', () => {
    const app = configureDiagnostics({
      spec: 'sozos=debug',
      sink: () => {},
      console: false
    })
    expect(() => app.suspect({ id: 4 })).not.toThrow()
    getLogger(['sozos', 'sia']).debug('handle 4')
    expect(app.records()[0]?.message.join('')).toContain('handle 4')
  })
})

/**
 * A key is one secret even when it is spelled three ways, so the number of keys the
 * logger remembers must not depend on how many spellings each one costs.
 */
/**
 * The same key arrives twice, spelled differently: bytes from one seam, and the hex
 * or base64 the seam next to it reads out of its own message.
 */
describe('one key named twice, in different forms', () => {
  const bytes = Uint8Array.from([
    0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04
  ])
  const hex = Buffer.from(bytes).toString('hex')
  const base64 = Buffer.from(bytes).toString('base64')

  const logged = () => {
    const app = configureDiagnostics({
      spec: 'sozos=debug',
      sink: () => {},
      console: false
    })
    return app
  }

  it('is still scrubbed in every form when the bytes come first', () => {
    const app = logged()
    app.suspect(bytes)
    // The hex is what the group is keyed by, so this is the spelling that used to
    // stand in for the whole group and drop the other two.
    app.suspect(hex)
    getLogger(['sozos', 'sia']).debug(`${hex} ${base64}`)
    const text = app.records()[0]?.message.join('') ?? ''
    expect(text).not.toContain(hex)
    expect(text).not.toContain(base64)
  })

  it('is still scrubbed in every form when a string comes first', () => {
    const app = logged()
    app.suspect(hex)
    app.suspect(bytes)
    getLogger(['sozos', 'sia']).debug(`${hex} ${base64}`)
    const text = app.records()[0]?.message.join('') ?? ''
    expect(text).not.toContain(hex)
    expect(text).not.toContain(base64)
  })
})

describe('several keys, each held as bytes', () => {
  const key = (seed: number) =>
    Uint8Array.from({ length: 8 }, (_, at) => (seed + at) % 256)

  it('keeps every one of them', () => {
    const keys = [key(0x10), key(0x30), key(0x50)]
    const app = configureDiagnostics({
      spec: 'sozos=debug',
      sink: () => {},
      console: false
    })
    for (const bytes of keys) app.suspect(bytes)
    getLogger(['sozos', 'sia']).debug(
      keys.map((bytes) => Buffer.from(bytes).toString('hex')).join(' ')
    )
    const text = app.records()[0]?.message.join('') ?? ''
    for (const bytes of keys)
      expect(text, Buffer.from(bytes).toString('hex')).not.toContain(
        Buffer.from(bytes).toString('hex')
      )
  })
})
