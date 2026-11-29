import { afterEach, expect, it, vi } from 'vitest'
import { SIA_OPTIMAL_DATA_BYTES } from '@sozos/sia-storage'
import { formatBytes } from '@/lib/utils'
import { PreviewChoice } from '@/components/steps/review/PreviewChoice'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

const { setMakePreviews, state } = vi.hoisted(() => ({
  setMakePreviews: vi.fn(),
  state: { makePreviews: false }
}))

vi.mock('@/context', () => ({
  useMigration: () => ({
    makePreviews: state.makePreviews,
    setMakePreviews
  })
}))

afterEach(() => {
  setMakePreviews.mockClear()
  state.makePreviews = false
})

it('starts off, because a preview spends a block nobody asked for', async () => {
  await render(<PreviewChoice />)
  const box = page.getByRole('checkbox', { name: 'Create image previews' })
  expect(box.element().getAttribute('aria-checked')).toBe('false')
  await expect.element(box).toBeVisible()
})

it('names the one block the previews travel in, not a per-file guess', async () => {
  await render(<PreviewChoice />)
  await expect
    .element(page.getByText(new RegExp(formatBytes(SIA_OPTIMAL_DATA_BYTES))))
    .toBeVisible()
  await expect
    .element(page.getByText(/one extra block together/i))
    .toBeVisible()
})

it('reports the choice upward instead of keeping it', async () => {
  await render(<PreviewChoice />)
  await page.getByRole('checkbox', { name: 'Create image previews' }).click()
  expect(setMakePreviews).toHaveBeenCalledWith(true)
})

it('shows the choice the context already holds when it is on', async () => {
  state.makePreviews = true
  await render(<PreviewChoice />)
  expect(
    page
      .getByRole('checkbox', { name: 'Create image previews' })
      .element()
      .getAttribute('aria-checked')
  ).toBe('true')
})
