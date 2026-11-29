import { describe, expect, it } from 'vitest'
import {
  approvalDisplay,
  ApprovalDisplay,
  approvalEndpoint,
  assertConnectionEndpoint,
  connectionEndpoint,
  getStorageProviders,
  indexerName,
  parseIndexerAddress,
  ProviderRequirement,
  safeApprovalUrl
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

it('reconnects a resumed import to the deployment its plan recorded', () => {
  // The screen's choice belongs to a new import: a resume that used it would write
  // to whichever account that provider holds.
  expect(
    connectionEndpoint({
      resuming: true,
      savedDeployment: 'https://indexer.example',
      providerUrl: 'https://sia.pinner.xyz'
    })
  ).toBe('https://indexer.example')
  expect(
    connectionEndpoint({
      resuming: true,
      savedDeployment: 'https://sia.storage',
      providerUrl: 'https://sia.pinner.xyz'
    })
  ).toBe('https://sia.storage')
})

it('answers a recorded deployment as it was written', () => {
  // The writer records the whole URL when the deployment has a path, and the origin
  // alone is another account. This also runs while the screen draws, so a record
  // this build cannot parse is reported when a connection opens, not thrown here.
  expect(
    connectionEndpoint({
      resuming: true,
      savedDeployment: 'https://indexer.example/api',
      providerUrl: 'https://sia.pinner.xyz'
    })
  ).toBe('https://indexer.example/api')
  expect(
    connectionEndpoint({
      resuming: true,
      savedDeployment: 'http://indexer.example',
      providerUrl: 'https://sia.pinner.xyz'
    })
  ).toBe('http://indexer.example')
})

it('uses the choice on screen for a new import, saved record or not', () => {
  expect(
    connectionEndpoint({
      resuming: false,
      savedDeployment: 'https://indexer.example',
      providerUrl: 'https://sia.pinner.xyz'
    })
  ).toBe('https://sia.pinner.xyz')
  expect(
    connectionEndpoint({
      resuming: false,
      savedDeployment: undefined,
      providerUrl: 'https://indexer.example'
    })
  ).toBe('https://indexer.example')
  // A field nobody has typed into yet leaves the screen with no endpoint to approve
  // against, which is not an address to refuse.
  expect(
    connectionEndpoint({
      resuming: false,
      savedDeployment: undefined,
      providerUrl: ''
    })
  ).toBe('')
})

it('names the host a saved record points at, whatever its scheme', () => {
  // The resume line and the approval dialog read this, and a record this build will
  // refuse to connect to is still a provider the screen has to name.
  expect(indexerName('https://indexer.example')).toBe('indexer.example')
  expect(indexerName('https://indexer.example/api')).toBe('indexer.example')
  expect(indexerName('http://indexer.example')).toBe('indexer.example')
  expect(indexerName('')).toBe('')
})

it('opens a connection only on an https endpoint, keeping its path', () => {
  // The record is answered as written while the screen draws, so the press that
  // opens the connection is where a plaintext endpoint is refused.
  expect(assertConnectionEndpoint('https://indexer.example/api')).toBe(
    'https://indexer.example/api'
  )
  expect(
    assertConnectionEndpoint(
      connectionEndpoint({
        resuming: false,
        savedDeployment: undefined,
        providerUrl: 'https://sia.storage'
      })
    )
  ).toBe('https://sia.storage')
  expect(() =>
    assertConnectionEndpoint(
      connectionEndpoint({
        resuming: true,
        savedDeployment: 'http://indexer.example',
        providerUrl: 'https://sia.pinner.xyz'
      })
    )
  ).toThrow(/https/)
  expect(() => assertConnectionEndpoint('indexer.example')).toThrow(/not a URL/)
})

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
