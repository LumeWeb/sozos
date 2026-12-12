import { expect, it } from 'vitest'
import { delay, isRailLimitUnreadable } from '@sozos/contracts'
import { createWriteRails } from '../rails'

it('runs as many commits at once as the device allows, and queues the rest', async () => {
  const rail = createWriteRails(() => 2)
  let running = 0
  let peak = 0
  const order: string[] = []
  const work = (name: string) =>
    rail(async () => {
      order.push(`start:${name}`)
      running += 1
      peak = Math.max(peak, running)
      await delay()
      running -= 1
      order.push(`end:${name}`)
    })
  await Promise.all([work('a'), work('b'), work('c'), work('d')])
  expect(peak).toBe(2)
  // The third and fourth start only after a rail frees, in the order they asked.
  expect(order.indexOf('start:c')).toBeGreaterThan(order.indexOf('end:a'))
  expect(order.indexOf('start:d')).toBeGreaterThan(order.indexOf('end:b'))
})

it('gives a freed rail to the caller that has waited longest', async () => {
  const rail = createWriteRails(() => 1)
  const started: string[] = []
  const hold = (name: string, wait: number) =>
    rail(async () => {
      started.push(name)
      await delay(wait)
    })
  await Promise.all([hold('first', 10), hold('second', 0), hold('third', 0)])
  expect(started).toEqual(['first', 'second', 'third'])
})

it('refuses a limit that is not a number, rather than parking every caller', async () => {
  // `running < NaN` is false for every caller, so a limit read from a device
  // signal that came back unusable would queue the first commit forever.
  let reads = 0
  const rail = createWriteRails(() => (reads++ === 0 ? Number.NaN : 1))
  await expect(rail(async () => undefined)).rejects.toThrow(
    'rail limit must be a finite number'
  )
  // The refusal is the call's own failure: the next read of a usable limit runs.
  expect(await rail(async () => 'ran')).toBe('ran')
})

it('never runs fewer than one, even if the device reports nonsense', async () => {
  const rail = createWriteRails(() => 0)
  let running = 0
  let peak = 0
  await Promise.all(
    ['a', 'b'].map((name) =>
      rail(async () => {
        running += 1
        peak = Math.max(peak, running)
        await delay()
        running -= 1
        void name
      })
    )
  )
  expect(peak).toBe(1)
})

it('does not admit a caller that arrives while a woken waiter owns the rail', async () => {
  const rail = createWriteRails(() => 1)
  let running = 0
  let peak = 0
  const hold = () =>
    rail(async () => {
      running += 1
      peak = Math.max(peak, running)
      await delay()
      running -= 1
    })
  let third: Promise<void> = Promise.resolve()
  const first = rail(async () => {
    running += 1
    peak = Math.max(peak, running)
    await delay()
    // Queued while this rail is still held, so it runs after the free and before
    // the woken waiter resumes: the one window where a second permit could appear.
    // Two hops: one to leave this body, one to leave the free that follows it.
    queueMicrotask(() => {
      queueMicrotask(() => {
        third = hold()
      })
    })
    running -= 1
  })
  await Promise.resolve()
  const second = hold()
  // One commit at a time is what keeps the peak at one slab set; two bodies here
  // would hold two.
  await Promise.all([first, second, third])
  expect(peak).toBe(1)
})

it('refuses a limit that is not a finite number, instead of waiting on a rail nobody frees', async () => {
  const rail = createWriteRails(() => Number.NaN)
  const work = async () => 'ran'

  // A permit that no comparison can pass leaves the first caller waiting for a
  // completion that never arrives, so the rail says what went wrong instead.
  await expect(rail(work)).rejects.toSatisfy(isRailLimitUnreadable)
})

it('reads the limit on every acquisition, so a later usable read still runs', async () => {
  const limits = [Number.NaN, 1]
  const rail = createWriteRails(() => limits.shift() ?? 1)
  const work = async () => 'ran'

  await expect(rail(work)).rejects.toSatisfy(isRailLimitUnreadable)
  await expect(rail(work)).resolves.toBe('ran')
})
