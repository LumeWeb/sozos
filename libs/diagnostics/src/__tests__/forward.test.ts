import { getLogger, resetSync } from '@logtape/logtape'
import { afterEach, describe, expect, it } from 'vitest'
import {
  configureForwarder,
  forwardingSink,
  installWorkerForwarder,
  SPEC_KEY,
  type WireRecord
} from '../forward'
import type { LogRecord } from '@logtape/logtape'

afterEach(() => resetSync())

const record = (
  message: string,
  properties: Record<string, unknown> = {}
): LogRecord => ({
  category: ['sozos', 'sia', 'access'],
  level: 'warning',
  message: [message],
  rawMessage: message,
  properties,
  timestamp: 7
})

const collected = () => {
  const posted: WireRecord[] = []
  return {
    posted,
    post: (message: unknown) => {
      posted.push((message as { sozosLog: WireRecord }).sozosLog)
    }
  }
}

describe('forwardingSink', () => {
  it('posts a plain record the boundary can clone', () => {
    const { posted, post } = collected()
    forwardingSink(post)(record('registration refused', { status: 403 }))
    expect(posted).toEqual([
      {
        category: ['sozos', 'sia', 'access'],
        level: 'warning',
        message: ['registration refused'],
        properties: { status: 403 },
        timestamp: 7
      }
    ])
  })

  it('costs the worker nothing when the tab is not listening', () => {
    const sink = forwardingSink(() => {
      throw new Error('DataCloneError: could not be cloned')
    })
    expect(() => sink(record('x'))).not.toThrow()
  })
})

describe('configureForwarder', () => {
  it('sends what the spec allows and drops what it does not', () => {
    const { posted, post } = collected()
    configureForwarder({ spec: 'sozos.cloud=debug', post })
    getLogger(['sozos', 'cloud', 'dropbox']).debug('asked the provider')
    getLogger(['sozos', 'sia', 'access']).debug('same level, other subtree')
    expect(posted.map((wire) => wire.category)).toEqual([
      ['sozos', 'cloud', 'dropbox']
    ])
  })

  it('scrubs before it posts, because a message may be pasted', () => {
    const { posted, post } = collected()
    configureForwarder({ spec: 'sozos=debug', post })
    getLogger(['sozos', 'sia', 'access']).warning('refused', {
      phrase: 'quiet lemon',
      url: 'https://sia.storage/register?sv=0.1&sc=abc&ss=def'
    })
    expect(posted[0]?.properties).toEqual({
      phrase: '[redacted]',
      url: 'https://sia.storage/register?sv=[redacted]&sc=[redacted]&ss=[redacted]'
    })
  })
})

describe('installWorkerForwarder', () => {
  it('configures at once when it was given a spec', () => {
    const { posted, post } = collected()
    installWorkerForwarder({ spec: 'sozos=info', post })
    getLogger(['sozos', 'sia']).info('worker is up')
    expect(posted.map((wire) => wire.message)).toEqual([['worker is up']])
  })

  it('listens through the global it took the listener from', () => {
    // A DOM method called with no receiver throws `Illegal invocation`, and this
    // one runs at a worker's module top level, before `expose()`.
    const receivers: unknown[] = []
    const original = (globalThis as { addEventListener?: unknown })
      .addEventListener
    ;(globalThis as { addEventListener?: unknown }).addEventListener =
      function (this: unknown, type: string) {
        if (type === 'message') receivers.push(this)
      }
    try {
      installWorkerForwarder({ post: () => {} })
      expect(receivers).toEqual([globalThis])
    } finally {
      if (original)
        (globalThis as { addEventListener?: unknown }).addEventListener =
          original
      else
        delete (globalThis as { addEventListener?: unknown }).addEventListener
    }
  })

  it('waits for the spec the main thread sends at spawn', () => {
    const listeners: ((event: MessageEvent) => void)[] = []
    const had = 'addEventListener' in globalThis
    const original = (globalThis as { addEventListener?: unknown })
      .addEventListener
    ;(globalThis as { addEventListener?: unknown }).addEventListener = (
      type: string,
      listener: (event: MessageEvent) => void
    ) => {
      if (type === 'message') listeners.push(listener)
    }
    try {
      const { posted, post } = collected()
      installWorkerForwarder({ post })
      getLogger(['sozos', 'sia']).info('before the app said anything')
      expect(posted).toEqual([])
      for (const listener of listeners)
        listener({ data: { [SPEC_KEY]: 'sozos=info' } } as MessageEvent)
      getLogger(['sozos', 'sia']).info('after')
      expect(posted.map((wire) => wire.message)).toEqual([['after']])
    } finally {
      if (had)
        (globalThis as { addEventListener?: unknown }).addEventListener =
          original
      else
        delete (globalThis as { addEventListener?: unknown }).addEventListener
    }
  })
})
