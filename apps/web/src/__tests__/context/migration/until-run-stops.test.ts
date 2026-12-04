import { expect, it } from 'vitest'
import { CANCEL_WAIT_TICKS, untilRunStops } from '@/context/migration/run'

it('keeps waiting until the run says it stopped', async () => {
  let ticks = 0
  const ticksSoFar: number[] = []
  const stopped = await untilRunStops(
    () => ticks < 3,
    async () => {
      ticks += 1
      ticksSoFar.push(ticks)
    }
  )
  expect(stopped).toBe(true)
  expect(ticksSoFar).toEqual([1, 2, 3])
})

it('gives up after the ceiling rather than holding a session open forever', async () => {
  // The caller has to be able to report something either way: a destination is
  // never closed under a job that is still writing, so this has to come back even
  // when the run does not.
  let ticks = 0
  const stopped = await untilRunStops(
    () => true,
    async () => {
      ticks += 1
    }
  )
  expect(stopped).toBe(false)
  expect(ticks).toBe(CANCEL_WAIT_TICKS)
})
