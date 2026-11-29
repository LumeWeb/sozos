import { expect, it } from 'vitest'
import {
  approvalDisplay,
  ApprovalDisplay,
  approvalEndpoint,
  connectionEndpoint,
  getStorageProviders
} from '@/provider-policy'

/**
 * Which endpoints this build will ask for approval.
 *
 * A listed provider is one the screen names, with a price and a signup page. An
 * indexer the build does not name is still a destination somebody typed, and it is
 * approved the way every unknown provider is: in its own tab. An address that is not
 * an https origin is neither.
 */

it('answers a listed provider as it is listed', () => {
  for (const provider of getStorageProviders())
    expect(approvalEndpoint(provider.url)).toBe(provider.url)
})

it('answers an indexer the build does not name', () => {
  expect(approvalEndpoint('https://indexer.example')).toBe(
    'https://indexer.example'
  )
  expect(approvalDisplay('https://indexer.example')).toBe(
    ApprovalDisplay.ExternalOnly
  )
})

it('refuses an address that is not an https origin', () => {
  expect(() => approvalEndpoint('http://indexer.example')).toThrow(/https/)
  expect(() => approvalEndpoint('not an address')).toThrow(/https/)
})

it('reconnects a saved import to the deployment its plan recorded', () => {
  // The screen's choice belongs to a new import: a resume that used it would write
  // to whichever account that provider holds.
  expect(
    connectionEndpoint({
      savedDeployment: 'https://indexer.example',
      providerUrl: 'https://sia.pinner.xyz'
    })
  ).toBe('https://indexer.example')
  expect(
    connectionEndpoint({
      savedDeployment: 'https://sia.storage',
      providerUrl: 'https://sia.pinner.xyz'
    })
  ).toBe('https://sia.storage')
})

it('uses the choice on screen when nothing was saved', () => {
  expect(
    connectionEndpoint({
      savedDeployment: undefined,
      providerUrl: 'https://sia.pinner.xyz'
    })
  ).toBe('https://sia.pinner.xyz')
  expect(
    connectionEndpoint({
      savedDeployment: undefined,
      providerUrl: 'https://indexer.example'
    })
  ).toBe('https://indexer.example')
  // A field nobody has typed into yet leaves the screen with no endpoint to approve
  // against, which is not an address to refuse.
  expect(
    connectionEndpoint({ savedDeployment: undefined, providerUrl: '' })
  ).toBe('')
})
