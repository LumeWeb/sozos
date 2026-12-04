import { expect, it, vi } from 'vitest'
import { destinationAccountOf, SiaStorageWriter } from '../index'
import type { SiaPackedWriter } from '@sozos/contracts'

const account = {
  accountKey: 'key',
  maxPinnedData: 20_000_000_000n,
  pinnedData: 3_500_000_000n,
  pinnedSize: 3_400_000_000n,
  remainingStorage: 16_500_000_000n,
  ready: true,
  app: { id: 'app', name: 'Sia Storage' },
  lastUsed: new Date(1_700_000_000_000)
}

it('states an account as the numbers a screen shows', () => {
  expect(destinationAccountOf(account)).toEqual({
    limitBytes: 20_000_000_000,
    pinnedBytes: 3_500_000_000,
    freeBytes: 16_500_000_000,
    lastUsedAt: 1_700_000_000_000
  })
})

it('never reports less than nothing free, whatever the indexer says', () => {
  expect(
    destinationAccountOf({ ...account, remainingStorage: -1n }).freeBytes
  ).toBe(0)
})

it('reads the account through the session the writer holds', async () => {
  const read = vi.fn(async () => destinationAccountOf(account))
  const writer = new SiaStorageWriter()
  await writer.initialize({
    writePacked: vi.fn(),
    account: read
  } as unknown as SiaPackedWriter)
  expect(await writer.account()).toEqual(destinationAccountOf(account))
  expect(read).toHaveBeenCalledOnce()
})

it('asks the person to reconnect when the session cannot answer for its account', async () => {
  const writer = new SiaStorageWriter()
  await writer.initialize({
    writePacked: vi.fn()
  } as unknown as SiaPackedWriter)
  await expect(writer.account()).rejects.toThrow(/reconnect/i)
})
