import type { LogRecord } from '@logtape/logtape'
import { describe, expect, it } from 'vitest'
import { cleanText, redactRecord, redacting } from '../redact'

const recordWith = (
  properties: Record<string, unknown>,
  message: unknown[] = ['x']
): LogRecord => ({
  category: ['sozos'],
  level: 'warning',
  message,
  rawMessage: 'x',
  properties,
  timestamp: 1
})

describe('cleanText', () => {
  it('drops the signatures a refusal quotes', () => {
    const text =
      'POST https://sia.storage/register?sv=0.1&sc=abcDEF123&ss=Zm9v%2Fbar failed'
    expect(cleanText(text)).toBe(
      'POST https://sia.storage/register?sv=[redacted]&sc=[redacted]&ss=[redacted] failed'
    )
  })

  it('drops a bearer token that was copied into a message', () => {
    expect(cleanText('Authorization: Bearer abcdefghijklmnop')).toBe(
      'Authorization: Bearer [redacted]'
    )
  })

  it('keeps a sentence short enough to read', () => {
    expect(cleanText('x'.repeat(400))).toHaveLength(301)
    expect(cleanText('x'.repeat(400)).endsWith('…')).toBe(true)
  })
})

describe('redactRecord', () => {
  it('replaces a property whose name says what it is', () => {
    const record = redactRecord(
      recordWith({
        recoveryPhrase: 'quiet lemon',
        accessToken: 'abc',
        jobId: 'job-1'
      })
    )
    expect(record.properties).toEqual({
      recoveryPhrase: '[redacted]',
      accessToken: '[redacted]',
      jobId: 'job-1'
    })
  })

  it('scrubs a signed URL nested inside a value', () => {
    const record = redactRecord(
      recordWith({ refusal: { message: 'see ?sc=abc&ss=def' } })
    )
    expect(record.properties).toEqual({
      refusal: { message: 'see ?sc=[redacted]&ss=[redacted]' }
    })
  })

  it('keeps an error as its name and message, scrubbed', () => {
    const record = redactRecord(
      recordWith({ cause: new Error('refused ?ss=secret') })
    )
    expect(record.properties).toEqual({
      cause: { name: 'Error', message: 'refused ?ss=[redacted]' }
    })
  })

  it('does not read a lazy value to log it', () => {
    let read = false
    const record = redactRecord(
      recordWith({
        later: () => {
          read = true
          return 'value'
        }
      })
    )
    expect(record.properties).toEqual({ later: '[value]' })
    expect(read).toBe(false)
  })

  it('bounds a value that points back at itself', () => {
    const loop: Record<string, unknown> = {}
    loop.self = loop
    expect(redactRecord(recordWith(loop)).properties).toEqual({
      self: '[cycle]'
    })
  })

  it('leaves the message template alone and scrubs what was interpolated', () => {
    const record = redactRecord(
      recordWith({}, ['GET ', 'https://x/y?sc=abc', ' failed'])
    )
    expect(record.message).toEqual([
      'GET ',
      'https://x/y?sc=[redacted]',
      ' failed'
    ])
  })
})

describe('redacting', () => {
  it('hands the sink a scrubbed record and not something else', () => {
    const seen: LogRecord[] = []
    redacting((record) => seen.push(record))(recordWith({ token: 'abc' }))
    expect(seen[0]?.properties).toEqual({ token: '[redacted]' })
    expect(seen[0]?.category).toEqual(['sozos'])
  })
})

/**
 * A value that is not a plain object is still a value a person reads.
 *
 * `Object.entries` collapses all four of these to `{}`, which is how a report ends
 * up with a field that says nothing at all.
 */
describe('values that are not plain objects', () => {
  it('keeps a date readable', () => {
    expect(redactRecord(recordWith({ when: new Date(0) })).properties).toEqual({
      when: '1970-01-01T00:00:00.000Z'
    })
  })

  it('reads a map as the object it stands for', () => {
    const map = new Map<string, unknown>([
      ['parts', 3],
      ['token', 'abc']
    ])
    expect(redactRecord(recordWith({ map })).properties).toEqual({
      map: { parts: 3, token: '[redacted]' }
    })
  })

  it('reads a set as the list it stands for', () => {
    expect(
      redactRecord(recordWith({ set: new Set(['a', 'b']) })).properties
    ).toEqual({
      set: ['a', 'b']
    })
  })

  it('names bytes by their length instead of printing them', () => {
    const payload = Uint8Array.from([172, 56, 217, 28])
    expect(redactRecord(recordWith({ payload })).properties).toEqual({
      payload: '[bytes 4]'
    })
  })

  it('redacts bytes by their key when the key already says what they are', () => {
    const appKey = Uint8Array.from([172, 56, 217, 28])
    expect(redactRecord(recordWith({ appKey })).properties).toEqual({
      appKey: '[redacted]'
    })
  })

  it('stops walking a collection that is too large to read', () => {
    const big = new Set(Array.from({ length: 80 }, (_, index) => index))
    expect(redactRecord(recordWith({ big })).properties).toEqual({
      big: expect.arrayContaining([0])
    })
    expect(
      (redactRecord(recordWith({ big })).properties as { big: unknown[] }).big
    ).toHaveLength(50)
  })
})

/**
 * A phrase is a value the app holds, and a message may quote it. Key names and
 * patterns cannot find that; naming the value can.
 */
describe('a value the app calls a secret', () => {
  const phrase = 'quiet lemon basket'

  it('is scrubbed wherever it appears, including prose with no telling key', () => {
    const record = redactRecord(
      recordWith({ note: `the phrase ${phrase} was refused` }, [
        'refusing ',
        phrase
      ]),
      [phrase]
    )
    expect(record.properties).toEqual({
      note: 'the phrase [redacted] was refused'
    })
    expect(record.message).toEqual(['refusing ', '[redacted]'])
  })

  it('is scrubbed before a pattern would have to find it', () => {
    const signed = 'https://x/register?sv=0.1&sc=abc'
    const record = redactRecord(recordWith({ url: signed }, [signed]), [signed])
    expect(record.properties).toEqual({ url: '[redacted]' })
    expect(record.message).toEqual(['[redacted]'])
  })

  it('is ignored when it is too short to be one, or longer than any message', () => {
    const record = redactRecord(
      recordWith({ note: 'a message about abc and about nothing' }),
      ['abc']
    )
    expect(record.properties).toEqual({
      note: 'a message about abc and about nothing'
    })
  })
})
