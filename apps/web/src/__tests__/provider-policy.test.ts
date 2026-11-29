import { expect, it } from 'vitest'
import {
  approvalDisplay,
  ApprovalDisplay,
  approvalEndpoint,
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
