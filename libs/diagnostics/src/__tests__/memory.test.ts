import type { LogRecord } from '@logtape/logtape'
import { describe, expect, it } from 'vitest'
import { createMemorySink } from '../memory'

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
