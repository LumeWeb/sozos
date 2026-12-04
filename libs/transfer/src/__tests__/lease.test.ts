import { afterEach, expect, it, vi } from 'vitest'
import { browserJobLease, type HeldJobLease } from '../lease'
afterEach(() => vi.unstubAllGlobals())
it('fails closed without Web Locks and never admits the operation', async () => {
  vi.stubGlobal('navigator', {})
  const work = vi.fn()
  await expect(browserJobLease.withExclusive('job', work)).rejects.toThrow(
    'Web Locks are unavailable'
  )
  expect(work).not.toHaveBeenCalled()
})
it('releases failed work, rejects overlap and expires the held guard after settlement', async () => {
  const active = new Set<string>()
  vi.stubGlobal('navigator', {
    locks: {
      request: async (
        name: string,
        _options: unknown,
        body: (lock: object | null) => Promise<unknown>
      ) => {
        if (active.has(name)) return body(null)
        active.add(name)
        try {
          return await body({})
        } finally {
          active.delete(name)
        }
      }
    }
  })
  let release!: () => void, guard: HeldJobLease | undefined
  const first = browserJobLease.withExclusive('job', async (held) => {
    guard = held
    await new Promise<void>((r) => {
      release = r
    })
    throw new Error('failed')
  })
  const failed = expect(first).rejects.toThrow('failed')
  await expect(
    browserJobLease.withExclusive('job', async () => {})
  ).rejects.toThrow('already running')
  release()
  await failed
  expect(guard!.lost.aborted).toBe(true)
  expect(() => guard!.assertHeld()).toThrow('no longer held')
  expect(
    await browserJobLease.withExclusive('job', async () => 'released')
  ).toBe('released')
})
