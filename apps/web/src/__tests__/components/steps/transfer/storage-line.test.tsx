import { expect, it } from 'vitest'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'
import { StorageLine } from '@/components/steps/transfer/StorageLine'

/**
 * The run's own line about the account it writes to. Free space explains a run
 * that stops for space; the freed figure explains why an import larger than the
 * free space could start at all.
 */
const gib = 1024 ** 3

it('states the free space and what the replacements gave back', async () => {
  await render(
    <StorageLine
      appName="Pinner"
      pinnedBytes={8 * gib}
      limitBytes={20 * gib}
      freedBytes={gib}
    />
  )
  const line = page.getByText(/8 GB used of 20 GB/)
  await expect.element(line).toBeVisible()
  // The freed figure is its own span, so it is read as its own line.
  await expect
    .element(page.getByText('1 GB freed by replacements'))
    .toBeVisible()
})

it('says nothing about freed space when nothing was replaced', async () => {
  await render(
    <StorageLine
      appName="Pinner"
      pinnedBytes={8 * gib}
      limitBytes={20 * gib}
      freedBytes={0}
    />
  )
  expect(page.getByText(/freed by replacements/).elements()).toHaveLength(0)
})
