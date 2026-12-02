import { describe, expect, it } from 'vitest'
import { STORAGE_KEY } from '../enable'
import { browserStorage, rememberSpec, storedSpec } from '../storage'

/** A browser in private mode, or one holding a `SecurityError` for this origin. */
const refusing = () =>
  ({
    getItem: () => {
      throw new Error('denied')
    },
    setItem: () => {
      throw new Error('denied')
    }
  }) as unknown as Storage

const working = () => {
  const entries = new Map<string, string>()
  return {
    entries,
    storage: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => void entries.set(key, value)
    } as unknown as Storage
  }
}

describe('the spec this browser remembers', () => {
  it('is written under the key this package names, and read back', () => {
    const { entries, storage } = working()
    rememberSpec('sozos.sia=debug', storage)
    expect([...entries.keys()]).toEqual([STORAGE_KEY])
    expect(storedSpec(storage)).toBe('sozos.sia=debug')
  })

  it('is nothing at all when storage is missing or refuses', () => {
    expect(storedSpec(null)).toBeNull()
    expect(storedSpec(refusing())).toBeNull()
    expect(() => rememberSpec('sozos=debug', refusing())).not.toThrow()
    expect(() => rememberSpec('sozos=debug', null)).not.toThrow()
  })

  it('is the browser own localStorage when nothing is passed', () => {
    expect(browserStorage()).toBe(globalThis.localStorage ?? null)
  })
})
