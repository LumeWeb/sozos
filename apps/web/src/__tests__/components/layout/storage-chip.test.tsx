import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'
import { StorageChip } from '@/components/layout/StorageChip'

/**
 * The header's one line about the account. It names the app the session is bound
 * to and what that account has free, and it is absent when there is no account to
 * ask — a header cannot promise storage nobody has connected.
 */
const writer = {
  getAppMeta: () => ({ name: 'Pinner' }),
  account: async () => ({ limitBytes: 20, pinnedBytes: 8, freeBytes: 12 })
}

const state = { destinationWriter: writer as unknown }
vi.mock('@/context', () => ({
  useMigration: () => state
}))

it('names the connected app and what it has free', async () => {
  await render(<StorageChip />)
  const chip = page.getByText(/Pinner/)
  await expect.element(chip).toBeVisible()
  expect(chip.element().textContent).toContain('12 B free')
})

it('says nothing before a destination is connected', async () => {
  state.destinationWriter = null
  await render(<StorageChip />)
  expect(page.getByText(/free/).elements()).toHaveLength(0)
})
