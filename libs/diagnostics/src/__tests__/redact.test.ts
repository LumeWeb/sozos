import type { LogRecord } from '@logtape/logtape'
import { describe, expect, it } from 'vitest'
import type { TextRule } from '../redact'
import {
  cleanText,
  MAX_STORED_TEXT,
  redactRecord,
  redacting,
  TEXT_RULES
} from '../redact'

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

  it('takes the path in front of an address rather than print part of it', () => {
    // The shipped local part runs over `/`, `?` and `=`, so an address in a query
    // is not separable from the path it sits on. Cutting at the separators would
    // print the head of the address and redact only the tail.
    expect(
      cleanText(
        'GET https://drive.example/files?user=someone@example.com failed'
      )
    ).toBe('GET https:[redacted] failed')
  })

  it('drops an address whose local part runs over a separator', () => {
    const refused = '/statements/john.smith/jsmith@example.com.pdf'
    expect(cleanText(refused)).not.toContain('john.smith')
  })

  it('drops a card number the file was named after', () => {
    const record = redactRecord(
      recordWith({ path: '/statements/4111 1111 1111 1111.pdf' }, [
        'could not import {path}',
        '/statements/4111 1111 1111 1111.pdf'
      ])
    )
    expect(record.properties).toEqual({ path: '/statements/[redacted].pdf' })
    expect(record.message).toEqual([
      'could not import {path}',
      '/statements/[redacted].pdf'
    ])
  })

  it('drops a bearer token that was copied into a message', () => {
    // The header rule takes the whole value, scheme word included.
    expect(cleanText('Authorization: Bearer abcdefghijklmnop')).toBe(
      'Authorization: [redacted]'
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

/**
 * The shapes this app's own credentials actually travel in.
 *
 * Each line here came from a real seam: a provider's refusal quoting its URL, a
 * callback carrying a `code`, a request whose headers somebody logged, and the
 * three encodings a URL arrives in when it has been through a proxy, an HTML
 * attribute or a JSON body.
 */
describe('the credentials this app carries', () => {
  const leaksNothing = (text: string) => cleanText(text)

  it('redacts a signed provider URL, however it was encoded on the way', () => {
    const shapes = [
      'https://p.example/api?sv=0xdeadbeef01&sc=0x1234&page=2',
      '{"url":"https://p.example/api?sv=0xdeadbeef01\\u0026page=2"}',
      'https://p.example/api%3Fsv%3D0xdeadbeef01%26page%3D2',
      'https://p.example/api?sv=0xdeadbeef01&amp;page=2',
      'https://p.example/api;sv=0xdeadbeef01;page=2'
    ]
    for (const shape of shapes) {
      const cleaned = leaksNothing(shape)
      expect(cleaned, shape).not.toContain('0xdeadbeef01')
      expect(cleaned, shape).toContain('[redacted]')
    }
  })

  it('redacts a credential in a query string, named any of the ways it is named', () => {
    for (const param of [
      'token',
      'sig',
      'signature',
      'key',
      'api_key',
      'client_secret'
    ])
      expect(
        leaksNothing(`https://p.example/cb?${param}=0xdeadbeef01`),
        param
      ).toBe(`https://p.example/cb?${param}=[redacted]`)
  })

  it('redacts a header dump, which spells a credential with no parameter', () => {
    for (const header of [
      'X-Sia-Signature: 0xdeadbeef0123456789',
      'Authorization: Bearer sl.Bv9xQ2ZabcDEF',
      'Cookie: sid=abc123def456'
    ])
      expect(leaksNothing(header), header).not.toMatch(
        /0xdeadbeef|sl\.Bv9x|abc123def/
      )
  })

  it('redacts a header dump that was serialized as JSON', () => {
    const dump = JSON.stringify({
      Authorization: 'Bearer sl.Bv9xQ2ZabcDEF',
      'X-Api-Key': 'k-0xdeadbeef01',
      Cookie: 'sid=abc123def456',
      'Content-Type': 'application/json'
    })
    const cleaned = cleanText(dump)
    expect(cleaned).not.toMatch(/sl\.Bv9x|0xdeadbeef01|abc123def456/)
    expect(cleaned).toContain('application/json')
  })

  it('redacts the account words under any name they are stored under', () => {
    const words =
      'abandon ability able about above absent absorb abstract absurd abuse access accident'
    for (const key of ['phrase', 'mnemonic', 'seed', 'words'])
      expect(
        redactRecord(recordWith({ [key]: words }), []).properties[key],
        key
      ).toBe('[redacted]')
  })
})

/**
 * The account words are the one secret with no parameter name, no header and no
 * colophon: somebody pastes them in, or a seam interpolates them into a sentence.
 * A run of twelve or more short lowercase words is what that looks like, and
 * ordinary English breaks the run on "a", "to", "of" and "is".
 */
describe('a recovery phrase with no name in front of it', () => {
  const words =
    'abandon ability able about above absent absorb abstract absurd abuse access accident'

  it('is redacted in the middle of a sentence', () => {
    const cleaned = cleanText(`account ready: ${words}, keep them safe`)
    expect(cleaned).not.toContain('abandon')
    expect(cleaned).toContain('[redacted]')
  })

  it('is redacted in the longer sets a wallet can generate', () => {
    const longer = `${words} account accuse achieve acid acoustic acquire across act action actor`
    expect(cleanText(longer)).toBe('[redacted]')
  })

  it('leaves a number that is not a card alone', () => {
    // The shipped pattern runs the Luhn check, so an order number does not read as
    // a card and is not worth losing from a report.
    expect(cleanText('refused /orders/4111 1111 1111 1112.pdf')).toBe(
      'refused /orders/4111 1111 1111 1112.pdf'
    )
  })

  it('takes a token out of the parameter that carried it before it looks at the shape', () => {
    expect(
      cleanText(
        'GET /files?access_token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc&page=2'
      )
    ).toBe('GET /files?access_token=[redacted]&page=2')
  })

  it('leaves an ordinary sentence alone', () => {
    const sentence =
      'the destination refused the connection and the app said to wait before trying again'
    expect(cleanText(sentence)).toBe(sentence)
  })

  it('leaves a short run of words alone', () => {
    const short =
      'abandon ability able about above absent absorb abstract absurd abuse'
    expect(cleanText(short)).toBe(short)
  })
})

/**
 * A rule with no sample is a rule nobody has seen work, and a new one cannot land
 * without proving it. The names are the list's own, so a rename shows up here too.
 */
describe('the text rule list', () => {
  const samples: Record<string, { input: string; gone: string }> = {
    signed: {
      input: 'https://p.example/api?sv=0xdeadbeef01',
      gone: '0xdeadbeef01'
    },
    header: {
      input: 'X-Sia-Signature: 0xdeadbeef0123456789',
      gone: '0xdeadbeef0123456789'
    },
    bearer: {
      input: 'copied Bearer sl.Bv9xQ2ZabcDEF here',
      gone: 'sl.Bv9xQ2ZabcDEF'
    },
    phrase: {
      input:
        'abandon ability able about above absent absorb abstract absurd abuse access accident',
      gone: 'abandon'
    },
    email: {
      input: 'the account holder is someone@example.com and asked why',
      gone: 'someone@example.com'
    },
    card: {
      input: 'refused /statements/4111 1111 1111 1111.pdf',
      gone: '4111 1111 1111 1111'
    },
    jwt: {
      input:
        'sent eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
      gone: 'eyJhbGciOiJIUzI1NiJ9'
    },
    ssn: {
      input: 'refused /taxes/return-123-45-6789.pdf',
      gone: '123-45-6789'
    },
    rrn: {
      input: 'refused /residency/900101-1234567.pdf',
      gone: '900101-1234567'
    }
  }

  it('has a sample for every rule', () => {
    expect(Object.keys(samples).sort()).toEqual(
      TEXT_RULES.map((rule) => rule.name).sort()
    )
  })

  it('redacts what each sample carries', () => {
    for (const [name, sample] of Object.entries(samples)) {
      const cleaned = cleanText(sample.input)
      expect(cleaned, name).not.toContain(sample.gone)
      expect(cleaned, name).toContain('[redacted]')
    }
  })

  it('is done when it is done, so a record scrubbed twice reads the same', () => {
    // A record is scrubbed once when a worker forwards it and again when a report
    // is written; a rule that keeps chewing would make those two disagree.
    for (const [name, sample] of Object.entries(samples)) {
      const once = cleanText(sample.input)
      expect(cleanText(once), name).toBe(once)
    }
    expect(cleanText('Authorization: Bearer abcdefghijklmnop')).toBe(
      'Authorization: [redacted]'
    )
  })
})

/**
 * How much text a rule is allowed to read.
 *
 * A record can carry a shard buffer, and a pattern whose local part runs to the end
 * of a string looking for its `@` costs more on one of those than the printed line
 * is worth, so 300 characters are read out of a window and the rest never reaches a
 * rule.
 */
describe('the window a rule reads', () => {
  it('stops every rule at 600 characters: the 300 it prints plus the 300 a secret needs', () => {
    // `MAX_TEXT` is the file's own and not exported, so the bound is the two lengths
    // its comment names: 300 printed, and 300 more for a secret that starts before
    // the cut, which `redactLiterals` will not consider longer than `MAX_TEXT`.
    const seen: number[] = []
    // `margin` is `MAX_TEXT`: the file's own unexported window, the extra a secret
    // may start before the cut. Named once so the two bounds cannot drift apart.
    const margin = 300
    const rules = TEXT_RULES as TextRule[]
    rules.push({
      name: 'probe',
      scrub: (text) => {
        seen.push(text.length)
        return text
      }
    })
    try {
      // Filler no rule matches, so every rule reads a value of this length and the
      // probe is the length of all of them rather than only of the last one.
      const text = `${'x '.repeat(499_990)} someone@example.com`
      expect(text).toHaveLength(1_000_000)
      cleanText(text)
      const printed = Math.max(...seen)
      // The stored copy runs at its own length, and a shard buffer is the value
      // that reaches it: 2,000 printed plus the same 300 for a secret.
      seen.length = 0
      cleanText(text, [], MAX_STORED_TEXT)
      // No rule matches the filler, so the longest read is the window itself: the
      // bound is asserted in both directions, so a window that grows or shrinks
      // without the constant changing fails here.
      expect(printed).toBe(600)
      expect(Math.max(...seen)).toBe(MAX_STORED_TEXT + margin)
    } finally {
      // The list is the package's, and the sample test above counts its names.
      rules.pop()
    }
  })
})

/**
 * One value can carry the same shape twice.
 *
 * Every shipped pattern is global, and `String.replace` with a global pattern walks
 * the whole string and resets `lastIndex`, so the second occurrence is scrubbed on
 * the same pass and on the next record through the same rule.
 */
describe('a shape that appears twice', () => {
  it('drops both numbers a refusal quoted', () => {
    const refused =
      'could not import /taxes/123-45-6789.pdf and /taxes/987-65-4321.pdf'
    const written = cleanText(refused)
    expect(written).not.toContain('123-45-6789')
    expect(written).not.toContain('987-65-4321')
  })
})
