import { describe, expect, it } from 'vitest'
import { attachWorkerLogging, recordFromWire, wireRecordOf } from '../receive'
import { RECORD_KEY, type WireRecord } from '../forward'

const wire: WireRecord = {
  category: ['sozos', 'sia', 'access'],
  level: 'warning',
  message: ['registration refused: ', 403],
  properties: { status: 403 },
  timestamp: 42
}

describe('wireRecordOf', () => {
  it('recognises the message a worker sends', () => {
    expect(wireRecordOf({ [RECORD_KEY]: wire })).toEqual(wire)
  })

  it('refuses anything that is not one, without throwing', () => {
    for (const data of [
      null,
      'sozos',
      42,
      {},
      { [RECORD_KEY]: null },
      { [RECORD_KEY]: { ...wire, category: 'sozos' } },
      { [RECORD_KEY]: { ...wire, category: [1] } },
      { [RECORD_KEY]: { ...wire, level: 'loud' } },
      { [RECORD_KEY]: { ...wire, message: 'refused' } },
      { [RECORD_KEY]: { ...wire, properties: null } },
      { [RECORD_KEY]: { ...wire, timestamp: '42' } }
    ])
      expect(wireRecordOf(data)).toBeUndefined()
  })
})

describe('recordFromWire', () => {
  it('restores what a formatter reads', () => {
    expect(recordFromWire(wire)).toEqual({
      category: ['sozos', 'sia', 'access'],
      level: 'warning',
      message: ['registration refused: ', 403],
      rawMessage: 'registration refused: ',
      properties: { status: 403 },
      timestamp: 42
    })
  })
})

describe('attachWorkerLogging', () => {
  const worker = () => {
    const listeners = new Set<(event: MessageEvent) => void>()
    return {
      listeners,
      addEventListener: (
        type: string,
        listener: (event: MessageEvent) => void
      ) => {
        if (type === 'message') listeners.add(listener)
      },
      removeEventListener: (
        type: string,
        listener: (event: MessageEvent) => void
      ) => {
        if (type === 'message') listeners.delete(listener)
      },
      send: (data: unknown) => {
        for (const listener of listeners) listener({ data } as MessageEvent)
      }
    }
  }

  it('passes on the records a worker sends', () => {
    const seen: WireRecord[] = []
    const busy = worker()
    attachWorkerLogging(busy, (record) => seen.push(record))
    busy.send({ [RECORD_KEY]: wire })
    expect(seen).toEqual([wire])
  })

  it('leaves the rest of the message channel alone', () => {
    const seen: WireRecord[] = []
    const busy = worker()
    attachWorkerLogging(busy, (record) => seen.push(record))
    busy.send({ sozosSending: { parts: 1 } })
    busy.send({ id: 1, type: 'RETURN' })
    expect(seen).toEqual([])
  })

  it('stops listening when told to, so a retired worker is not retained', () => {
    const seen: WireRecord[] = []
    const busy = worker()
    const stop = attachWorkerLogging(busy, (record) => seen.push(record))
    stop()
    busy.send({ [RECORD_KEY]: wire })
    expect(seen).toEqual([])
    expect(busy.listeners.size).toBe(0)
  })
})
