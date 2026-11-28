import { expect, it } from 'vitest'
import { delay } from '../delay'

/**
 * A wait that resolves and nothing else.
 *
 * Callers rely on one property: the sleep is over before the continuation runs.
 * The order two waits finish in follows from their durations, so the duration is
 * what is pinned.
 */

it('waits at least as long as it was asked to', async () => {
  const started = Date.now()
  await delay(20)
  expect(Date.now() - started).toBeGreaterThanOrEqual(19)
})
