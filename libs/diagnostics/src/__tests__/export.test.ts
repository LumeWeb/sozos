import { describe, expect, it, vi, afterEach } from 'vitest'
import type { Diagnostics } from '../configure'
import { diagnosticsText, downloadDiagnostics, environmentOf } from '../export'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const empty = (): Diagnostics => ({
  spec: 'sozos=warning',
  records: () => [],
  receive: () => {},
  watch: () => () => {},
  suspect: () => {},
  clear: () => {}
})

describe('environmentOf', () => {
  it('scrubs the address, which may be an OAuth callback', () => {
    vi.stubGlobal('location', {
      origin: 'https://sozos.test',
      href: 'https://sozos.test/#/connect?code=ab12cd&state=ef34gh'
    })
    expect(environmentOf()).toMatchObject({
      origin: 'https://sozos.test',
      href: 'https://sozos.test/#/connect?code=[redacted]&state=[redacted]'
    })
  })
})

describe('environmentOf on a long address', () => {
  it('keeps the route a report needs, past the length a message is cut at', () => {
    const route = `#/transfer/${'a'.repeat(400)}?log=sozos.sia%3Ddebug&code=ab12cd`
    vi.stubGlobal('location', {
      origin: 'https://sozos.test',
      href: `https://sozos.test/${route}`
    })
    const href = environmentOf().href ?? ''
    expect(href).toContain('#/transfer/')
    expect(href).toContain('log=sozos.sia%3Ddebug')
    expect(href).not.toContain('code=ab12cd')
    expect(href.length).toBeGreaterThan(300)
    expect(href).not.toContain('…')
  })
})

describe('diagnosticsText', () => {
  it('puts the build in a header the records cannot be read without', () => {
    const text = diagnosticsText([], { app: { build: 'abc' } }, {})
    expect(text.trim().split('\n')).toHaveLength(1)
    expect(JSON.parse(text)).toMatchObject({
      kind: 'sozos-diagnostics',
      app: { build: 'abc' },
      spec: null
    })
  })
})

/**
 * The one failure this path cannot have: the person is downloading the file
 * because the screen is broken, so an empty or cancelled download helps nobody.
 */
describe('downloadDiagnostics', () => {
  it('revokes the blob URL only after the click has been read', () => {
    vi.useFakeTimers()
    const order: string[] = []
    const revoked: string[] = []
    const clicked: string[] = []
    vi.stubGlobal('URL', {
      createObjectURL: () => 'blob:report',
      revokeObjectURL: (url: string) => {
        order.push('revoke')
        revoked.push(url)
      }
    })
    vi.stubGlobal('document', {
      createElement: () => ({
        href: '',
        download: '',
        rel: '',
        click: () => {
          order.push('click')
          clicked.push('click')
        }
      })
    })

    downloadDiagnostics(empty(), {})

    expect(clicked).toEqual(['click'])
    expect(revoked).toEqual([])
    vi.advanceTimersByTime(120_000)
    expect(revoked).toEqual(['blob:report'])
    expect(order).toEqual(['click', 'revoke'])
  })

  it('still revokes when the click throws, instead of leaking the blob', () => {
    vi.useFakeTimers()
    const revoked: string[] = []
    vi.stubGlobal('URL', {
      createObjectURL: () => 'blob:report',
      revokeObjectURL: (url: string) => revoked.push(url)
    })
    vi.stubGlobal('document', {
      createElement: () => ({
        href: '',
        download: '',
        rel: '',
        click: () => {
          throw new Error('the anchor refused')
        }
      })
    })

    expect(() => downloadDiagnostics(empty(), {})).toThrow('the anchor refused')
    vi.advanceTimersByTime(120_000)
    expect(revoked).toEqual(['blob:report'])
  })
})
