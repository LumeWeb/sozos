import { expect, it } from 'vitest'
import { isAdmissionRejected } from '..'

it('exposes the wire-safe pre-dispatch signal without treating ordinary failures as safe to retry', () => {
  const rejectedBeforeDispatch = Object.assign(
    new Error('Invalid recovery phrase'),
    {
      name: 'SiaAdmissionRejected'
    }
  )
  expect(isAdmissionRejected(rejectedBeforeDispatch)).toBe(true)
  expect(isAdmissionRejected(new Error('Invalid recovery phrase'))).toBe(false)
  expect(isAdmissionRejected(new Error('Registration outcome unknown'))).toBe(
    false
  )
})
