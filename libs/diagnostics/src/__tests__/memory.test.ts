import type { LogRecord } from '@logtape/logtape'
import { describe, expect, it } from 'vitest'
import { configureDiagnostics, forgetDiagnostics } from '../configure'
import { createMemorySink } from '../memory'
import { getLogger, resetSync } from '@logtape/logtape'
import { afterEach } from 'vitest'

afterEach(() => {
  resetSync()
  forgetDiagnostics()
})

const record = (timestamp: number): LogRecord => ({
  category: ['sozos'],
  level: 'info',
  message: ['working'],
  rawMessage: 'working',
  properties: {},
  timestamp
})

describe('createMemorySink', () => {
  it('keeps what fits, oldest first', () => {
    const sink = createMemorySink(3)
    sink(record(1))
    sink(record(2))
    expect(sink.records().map((held) => held.timestamp)).toEqual([1, 2])
  })

  it('keeps the newest once the window is full', () => {
    const sink = createMemorySink(3)
    for (const at of [1, 2, 3, 4, 5]) sink(record(at))
    expect(sink.records().map((held) => held.timestamp)).toEqual([3, 4, 5])
  })

  it('forgets everything when cleared', () => {
    const sink = createMemorySink(2)
    sink(record(1))
    sink.clear()
    expect(sink.records()).toEqual([])
    sink(record(2))
    expect(sink.records().map((held) => held.timestamp)).toEqual([2])
  })

  it('refuses a window it cannot hold', () => {
    expect(() => createMemorySink(0)).toThrow(RangeError)
    expect(() => createMemorySink(1.5)).toThrow(RangeError)
  })
})

/**
 * The window outlives the log line, so what it holds has to be bounded at the point
 * it is held: a record is the caller's object, and a shard buffer is 64 MB.
 */
describe('what the window keeps', () => {
  it('is a bounded copy, not the object that was logged', () => {
    const app = configureDiagnostics({
      spec: 'sozos=debug',
      sink: () => {},
      console: false
    })
    const big = new Array(10_000).fill('x'.repeat(50))
    getLogger(['sozos', 'transfer']).debug('{items}', { items: big })

    const held = app.records()[0]?.properties.items as unknown[]
    expect(held.length).toBeLessThanOrEqual(50)
    expect(JSON.stringify(held).length).toBeLessThan(4_000)
  })

  it('is a copy, so a caller that reuses its array cannot rewrite the report', () => {
    const app = configureDiagnostics({
      spec: 'sozos=debug',
      sink: () => {},
      console: false
    })
    const reused = ['one', 'two', 'three']
    getLogger(['sozos', 'transfer']).debug('{items}', { items: reused })
    reused.length = 0

    expect(app.records()[0]?.properties.items).toEqual(['one', 'two', 'three'])
  })

  it('holds bytes as their size, not as the buffer', () => {
    const app = configureDiagnostics({
      spec: 'sozos=debug',
      sink: () => {},
      console: false
    })
    getLogger(['sozos', 'transfer']).debug('{shard}', {
      shard: new Uint8Array(64 * 1024)
    })
    expect(app.records()[0]?.properties.shard).toBe('[bytes 65536]')
  })
})

/**
 * LogTape puts an interpolated value in `message` and again under its name in
 * `properties`, so the same object is cleaned twice in one record. The second visit
 * has to read the cleaned value, not the placeholder a cycle reads.
 */
describe('a value that appears twice in one record', () => {
  it('is cleaned in both places, and only a real cycle reads as one', () => {
    const app = configureDiagnostics({
      spec: 'sozos=debug',
      sink: () => {},
      console: false
    })
    const shared = { shard: new Uint8Array(1024), at: 1 }
    getLogger(['sozos', 'transfer']).debug('{shard} {at}', shared)

    const logged = app.records()[0]
    const held = logged?.properties as { shard: unknown; at: unknown }
    expect(held.shard).toBe('[bytes 1024]')
    expect(held.at).toBe(1)
    expect(JSON.stringify(logged)).not.toContain('[cycle]')
  })

  it('reads as a cycle when it points back at itself', () => {
    const app = configureDiagnostics({
      spec: 'sozos=debug',
      sink: () => {},
      console: false
    })
    const loop: { self?: unknown } = {}
    loop.self = loop
    getLogger(['sozos', 'transfer']).debug('{loop}', { loop })
    expect(JSON.stringify(app.records()[0]?.properties)).toContain('[cycle]')
  })
})

/**
 * A secret learned after the fact has to still be in the window when it is learned,
 * so the length kept is longer than the length printed. Clipping to the printed
 * length on the way in leaves the first characters of a secret in the report and
 * nothing for `suspect` to match later.
 */
describe('a string longer than a message is allowed to be', () => {
  it('is kept long enough to find a secret that straddles the print cut', () => {
    const app = configureDiagnostics({
      spec: 'sozos=debug',
      sink: () => {},
      console: false
    })
    // A key that no pattern can recognise, straddling the cut: a window that keeps
    // only the 300 characters a report prints hands back its first twenty
    // characters and leaves `suspect` nothing to match.
    const key = '9f3a'.repeat(10)
    const straddling = `${'x'.repeat(280)} ${key} ${'y'.repeat(400)}`
    getLogger(['sozos', 'destination']).debug('{text}', {
      text: straddling
    })
    app.suspect(key)

    const text = String(app.records()[0]?.properties.text)
    expect(text).not.toContain(key.slice(0, 15))
    expect(text).toContain('[redacted]')
    // 300 characters and the ellipsis that says there were more.
    expect(text.length).toBeLessThanOrEqual(301)
    expect(text.endsWith('…')).toBe(true)
  })
})
