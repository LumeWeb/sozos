import { expect, it } from 'vitest'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'
import { StorageUse } from '@/components/steps/review/StorageUse'
import type { ImportFit } from '@/lib/import-fit'

/**
 * Two numbers and one bar. The question is whether the import fits, so the answer
 * is stated where the figures are, and a refusal is stated in the same place
 * rather than only on the press that does nothing.
 */
const gib = 1024 ** 3

const fit = (over: Partial<ImportFit> = {}): ImportFit => ({
  peakBytes: 7 * gib,
  freedBytes: gib,
  pinnedBytes: 8 * gib,
  freeBytes: 12 * gib,
  neededBytes: 7 * gib,
  fits: true,
  shortBytes: 0,
  ...over
})

const account = {
  limitBytes: 20 * gib,
  pinnedBytes: 8 * gib,
  freeBytes: 12 * gib
}

it('states what is free and what the import takes of it', async () => {
  await render(
    <StorageUse account={account} fit={fit()} replaced={240} appName="Pinner" />
  )
  const section = page.getByRole('region', { name: 'Your Pinner storage' })
  await expect.element(section).toBeVisible()
  await expect.element(section.getByText('8 GB used')).toBeVisible()
  await expect.element(section.getByText(/of 20 GB/)).toBeVisible()
  await expect.element(section.getByText(/needs 7 GB in blocks/)).toBeVisible()
  // The replaced copies are why the import can be larger than the free space.
  await expect
    .element(section.getByText(/240 replaced files go first/))
    .toBeVisible()
})

it('says the shortfall where the numbers are', async () => {
  await render(
    <StorageUse
      account={{
        limitBytes: 20 * gib,
        pinnedBytes: 18 * gib,
        freeBytes: 2 * gib
      }}
      fit={fit({
        freeBytes: 2 * gib,
        neededBytes: 5 * gib,
        fits: false,
        shortBytes: 3 * gib
      })}
      replaced={0}
      appName="Pinner"
    />
  )
  await expect.element(page.getByRole('alert')).toBeVisible()
  expect(page.getByRole('alert').element().textContent).toContain(
    'needs 3 GB more than the account has free'
  )
  // Nothing is said about replacements when there are none to make.
  expect(page.getByText(/go first/).elements()).toHaveLength(0)
})

it('says a replaced copy that shared its block frees nothing', async () => {
  await render(
    <StorageUse
      account={account}
      fit={fit({ freedBytes: 0 })}
      replaced={12}
      appName="Pinner"
    />
  )
  await expect
    .element(page.getByText(/a copy that shared its block frees nothing/))
    .toBeVisible()
})

it('draws an import that overruns the account as overrunning it', async () => {
  // The bar is drawn against the larger of the limit and what the run would pin.
  // Scaling to the limit alone makes an overrun read as an exact fit.
  await render(
    <StorageUse
      account={{
        limitBytes: 20 * gib,
        pinnedBytes: 18 * gib,
        freeBytes: 2 * gib
      }}
      fit={fit({
        pinnedBytes: 18 * gib,
        neededBytes: 5 * gib,
        freeBytes: 2 * gib,
        fits: false,
        shortBytes: 3 * gib
      })}
      replaced={0}
      appName="Pinner"
    />
  )
  const segment = document.querySelector(
    '[data-slot="storage-import"]'
  ) as HTMLElement
  // 5 GiB of the 23 GiB the run would reach: the track ends where the overrun is
  // drawn, not at the limit the account does not have.
  expect(segment.style.getPropertyValue('--import-width')).toBe('21.74%')
})
