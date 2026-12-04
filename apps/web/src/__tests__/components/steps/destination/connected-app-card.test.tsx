import { expect, it } from 'vitest'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'
import { ConnectedAppCard } from '@/components/steps/destination/ConnectedAppCard'
import type { DestinationConnection } from '@/components/steps/destination/use-destination-connection'

/**
 * The first frame that can ask the account what it holds, and the one where a
 * person can still choose a different app or free space before picking files.
 */
const gib = 1024 ** 3

const connection = (account?: unknown) =>
  ({
    destinationWriter: {
      getAppMeta: () => ({ name: 'Pinner' }),
      ...(account ? { account: async () => account } : {})
    },
    selected: null,
    cancelConnection: async () => {}
  }) as unknown as DestinationConnection

it('says what the connected account has free', async () => {
  await render(
    <ConnectedAppCard
      connection={connection({
        limitBytes: 20 * gib,
        pinnedBytes: 18 * gib,
        freeBytes: 2 * gib
      })}
    />
  )
  await expect.element(page.getByText('18 GB used')).toBeVisible()
  await expect.element(page.getByText(/of 20 GB/)).toBeVisible()
})

it('says nothing when the account did not answer', async () => {
  await render(<ConnectedAppCard connection={connection()} />)
  await expect.element(page.getByText(/is ready/)).toBeVisible()
  expect(page.getByText(/used/).elements()).toHaveLength(0)
})
