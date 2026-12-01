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
