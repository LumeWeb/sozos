import { describe, expect, it } from 'vitest'
import { isSilentSpec, parseSpec } from '../spec'

describe('parseSpec', () => {
  it('reads a category and a level', () => {
    expect(parseSpec('sozos.cloud=debug').entries).toEqual([
      { category: ['sozos', 'cloud'], level: 'debug' }
    ])
  })

  it('reads the level names a person actually types', () => {
    expect(parseSpec('a=warn').entries[0]?.level).toBe('warning')
    expect(parseSpec('a=err').entries[0]?.level).toBe('error')
  })

  it('applies a bare level to the app root', () => {
    expect(parseSpec('debug').entries).toEqual([
      { category: ['sozos'], level: 'debug' }
    ])
  })

  it('treats the off spellings as silence', () => {
    for (const text of ['off', 'none', 'silent', '0'])
      expect(parseSpec(`sozos.app=${text}`).entries[0]?.level).toBeNull()
  })

  it('lets * mean the whole tree, LogTape included', () => {
    expect(parseSpec('*=trace').entries).toEqual([
      { category: [], level: 'trace' }
    ])
  })

  it('keeps what it understood and reports the rest', () => {
    const parsed = parseSpec(
      'sozos.cloud=debug, sozos.sia=loud, =info, sozos.app=off'
    )
    expect(parsed.entries).toEqual([
      { category: ['sozos', 'cloud'], level: 'debug' },
      { category: ['sozos', 'app'], level: null }
    ])
    expect(parsed.rejected).toEqual(['sozos.sia=loud', '=info'])
  })

  it('rejects a category with an empty segment', () => {
    for (const text of ['sozos.=debug', '.sozos=debug', 'sozos..sia=debug'])
      expect(parseSpec(text).rejected, text).toEqual([text])
  })

  it('ignores stray separators instead of rejecting the spec', () => {
    expect(parseSpec(' , sozos=info, ').entries).toEqual([
      { category: ['sozos'], level: 'info' }
    ])
  })
})

describe('isSilentSpec', () => {
  it('is true when everything the spec names is turned off', () => {
    expect(isSilentSpec('off')).toBe(true)
    expect(isSilentSpec('sozos=off, sozos.sia=none')).toBe(true)
    expect(isSilentSpec('* = 0')).toBe(true)
  })

  it('is false when any part of it asks for records', () => {
    expect(isSilentSpec('')).toBe(false)
    expect(isSilentSpec('sozos=off, sozos.sia=debug')).toBe(false)
    expect(isSilentSpec('sozos.cloud=loud')).toBe(false)
  })
})
