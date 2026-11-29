import { afterEach, expect, it, vi } from 'vitest'
import { renderHook } from 'vitest-browser-react'
import type { SendingProgress } from '@sozos/contracts'
import { useSendingBlocks } from '@/components/steps/transfer/use-sending-blocks'

/**
 * A block's clock is the screen's, not the destination's.
 *
 * Shard callbacks are seconds apart, and the number under the bar would read as a
 * hung screen if it only moved when the destination spoke. So the elapsed time is
 * the last reported number plus the wait since it arrived — which means a render
 * for any other reason must not restart that wait.
 */

const block = (elapsedMs: number): SendingProgress => ({
  parts: 1,
  totalParts: 4,
  bytes: 10,
  totalBytes: 40,
  elapsedMs,
  itemIds: ['item-1']
})

afterEach(() => {
  vi.useRealTimers()
})

it('keeps counting between the reports a block did not make', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
  const reported = block(0)
  const { result, rerender } = await renderHook(
    (blocks: SendingProgress[] = []) => useSendingBlocks(blocks, true),
    { initialProps: [reported] }
  )
  expect(result.current.detailFor(reported)).toBe('1 of 4 parts · 0:00')

  // Three seconds with no new number, and a render of the list for its own
  // reasons: the same block, in a new array.
  vi.setSystemTime(3000)
  await rerender([reported])

  expect(result.current.detailFor(reported)).toBe('1 of 4 parts · 0:03')
})
