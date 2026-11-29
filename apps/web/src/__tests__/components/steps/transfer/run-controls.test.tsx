import { afterEach, expect, it, vi } from 'vitest'
import { RunControls } from '@/components/steps/transfer/RunControls'
import { RunPhase } from '@/components/steps/transfer/run-figures'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'

/**
 * A pause is honoured between files, so asking for one does not freeze the file
 * already streaming. While it copies, the pause control says it is waiting and
 * stays disabled, and the way back out is offered beside it.
 */

afterEach(() => {
  vi.clearAllMocks()
})

it('asks for one pause, and offers the way back out while it is honoured', async () => {
  const onPause = vi.fn()
  const onContinue = vi.fn()
  const view = await render(
    <RunControls
      phase={RunPhase.Running}
      onPause={onPause}
      onContinue={onContinue}
    />
  )
  await userEvent.click(page.getByRole('button', { name: 'Pause import' }))
  expect(onPause).toHaveBeenCalledTimes(1)

  await view.rerender(
    <RunControls
      phase={RunPhase.Pausing}
      onPause={onPause}
      onContinue={onContinue}
    />
  )
  const pausing = page
    .getByRole('button', { name: 'Pausing…' })
    .element() as HTMLButtonElement
  expect(pausing.disabled).toBe(true)
  await userEvent.click(page.getByRole('button', { name: 'Keep importing' }))
  expect(onContinue).toHaveBeenCalledTimes(1)

  await view.rerender(
    <RunControls
      phase={RunPhase.Paused}
      onPause={onPause}
      onContinue={onContinue}
    />
  )
  await expect
    .element(page.getByRole('button', { name: 'Pausing…' }))
    .not.toBeInTheDocument()
  await userEvent.click(page.getByRole('button', { name: 'Continue import' }))
  expect(onContinue).toHaveBeenCalledTimes(2)
})
