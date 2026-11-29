import { describe, expect, it } from 'vitest'
import {
  ApprovalDisplay,
  approvalDisplay,
  getStorageProviders,
  indexerName,
  parseIndexerAddress,
  ProviderRequirement,
  safeApprovalUrl
} from '@/provider-policy'

describe('storage-provider guidance', () => {
  it('distinguishes a documented free account from a provider requiring a paid plan without inventing prices', () => {
    const providers = getStorageProviders()
    expect(
      providers.map(({ name, requirement, signupUrl }) => [
        name,
        requirement,
        signupUrl
      ])
    ).toEqual([
      [
        'Pinner',
        ProviderRequirement.PaidAccount,
        'https://account.pinner.xyz/'
      ],
      [
        'Sia Storage',
        ProviderRequirement.FreeAccount,
        'https://sia.storage/app'
      ]
    ])
    expect(providers.every(({ price }) => price === undefined)).toBe(true)
  })

  it('uses a separate tab for Sia Storage, whose hosted approval cannot be framed', () => {
    expect(approvalDisplay('https://sia.storage')).toBe(
      ApprovalDisplay.ExternalOnly
    )
    expect(approvalDisplay('https://sia.storage:443/')).toBe(
      ApprovalDisplay.ExternalOnly
    )
  })

  it('offers an iframe with a tab fallback for the other listed provider', () => {
    expect(approvalDisplay('https://sia.pinner.xyz')).toBe(
      ApprovalDisplay.EmbedWithFallback
    )
    expect(approvalDisplay('https://unknown.example')).toBe(
      ApprovalDisplay.ExternalOnly
    )
  })

  it('rejects non-HTTPS and credential-bearing approval addresses before embedding or opening them', () => {
    for (const url of [
      'javascript:alert(1)',
      'http://example.com/approve',
      'https://user:pass@example.com/approve'
    ]) {
      expect(() => safeApprovalUrl(url)).toThrow(/approval address/)
    }
    expect(safeApprovalUrl('https://provider.example/approve')).toBe(
      'https://provider.example/approve'
    )
  })

  it('takes an indexer typed without a scheme as https, and keeps only its origin', () => {
    expect(parseIndexerAddress('sia.example')).toBe('https://sia.example')
    expect(parseIndexerAddress('  sia.example  ')).toBe('https://sia.example')
    expect(parseIndexerAddress('https://sia.example:8443/base?x=1')).toBe(
      'https://sia.example:8443'
    )
    expect(parseIndexerAddress('sia.example:8443')).toBe(
      'https://sia.example:8443'
    )
  })

  it('refuses a custom indexer that is not an https origin', () => {
    for (const address of [
      'http://sia.example',
      'https://user:pass@sia.example'
    ])
      expect(() => parseIndexerAddress(address)).toThrow(/https origin/)
    expect(() => parseIndexerAddress('   ')).toThrow(/Enter an indexer address/)
  })

  it('names a custom indexer by the host it points at', () => {
    expect(indexerName('https://sia.example:8443')).toBe('sia.example:8443')
    expect(indexerName('not an address')).toBe('')
  })
})
