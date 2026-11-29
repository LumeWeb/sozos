import { expect, it } from 'vitest'
import { previewsEnabled, setPreviewsEnabled } from '@/lib/preview-preference'

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key)
    },
    setItem: (key: string, value: string) => {
      map.set(key, value)
    }
  }
}

it('is off until someone asks for it', () => {
  const storage = memoryStorage()
  expect(previewsEnabled(storage)).toBe(false)
  setPreviewsEnabled(true, storage)
  expect(previewsEnabled(storage)).toBe(true)
  setPreviewsEnabled(false, storage)
  expect(previewsEnabled(storage)).toBe(false)
})

it('survives storage being unavailable or refusing writes', () => {
  expect(previewsEnabled(undefined)).toBe(false)
  const refusing = memoryStorage()
  refusing.setItem = () => {
    throw new Error('quota')
  }
  refusing.getItem = () => {
    throw new Error('blocked')
  }
  expect(previewsEnabled(refusing)).toBe(false)
  expect(() => setPreviewsEnabled(true, refusing)).not.toThrow()
})
