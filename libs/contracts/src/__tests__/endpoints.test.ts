import { describe, expect, it } from 'vitest'
import { sameBinding, validBinding, type EndpointBinding } from '../endpoints'

const binding: EndpointBinding = {
  adapter: 'sia-storage',
  deployment: 'sia.storage',
  principal: 'app-key',
  namespace: 'documents',
  root: '/'
}

describe('validBinding', () => {
  it('accepts the five required observations', () => {
    expect(validBinding(binding)).toBe(true)
  })

  it('accepts the two optional observations when they are present', () => {
    expect(
      validBinding({
        ...binding,
        applicationId: 'app',
        credentialPublicId: 'c1'
      })
    ).toBe(true)
  })

  for (const field of [
    'adapter',
    'deployment',
    'principal',
    'namespace',
    'root'
  ])
    it(`refuses a missing or empty ${field}`, () => {
      expect(validBinding({ ...binding, [field]: '' })).toBe(false)
      expect(validBinding({ ...binding, [field]: undefined })).toBe(false)
      expect(validBinding({ ...binding, [field]: 1 })).toBe(false)
    })

  for (const field of ['applicationId', 'credentialPublicId'])
    it(`refuses an empty ${field}, since present-but-blank is not an identity`, () => {
      expect(validBinding({ ...binding, [field]: '' })).toBe(false)
      expect(validBinding({ ...binding, [field]: null })).toBe(false)
    })

  it('refuses a field that is not part of the comparison', () => {
    expect(validBinding({ ...binding, email: 'someone@example.com' })).toBe(
      false
    )
  })

  for (const value of [null, undefined, 'sia-storage', [], 42])
    it(`refuses ${JSON.stringify(value)} without touching it`, () => {
      expect(validBinding(value)).toBe(false)
    })
})

describe('sameBinding', () => {
  it('treats two connections to one account as one', () => {
    expect(sameBinding(binding, { ...binding })).toBe(true)
  })

  it('separates accounts that differ in any compared field', () => {
    for (const field of [
      'adapter',
      'deployment',
      'principal',
      'namespace',
      'root',
      'applicationId'
    ])
      expect(sameBinding(binding, { ...binding, [field]: 'other' })).toBe(false)
  })

  it('separates a binding that names a credential from one that does not', () => {
    expect(sameBinding(binding, { ...binding, credentialPublicId: 'c1' })).toBe(
      false
    )
  })
})
