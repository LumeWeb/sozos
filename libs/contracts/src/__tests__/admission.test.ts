import { expect, it } from 'vitest'
import {
  admissionRejected,
  isAdmissionRejected,
  SIA_ADMISSION_REJECTED
} from '../admission'

it('marks a refusal so it survives the worker boundary', () => {
  const error = admissionRejected('A Sia operation is already in progress')
  expect(error.name).toBe(SIA_ADMISSION_REJECTED)
  expect(error.message).toBe('A Sia operation is already in progress')
  expect(isAdmissionRejected(error)).toBe(true)
})

it('does not treat an ordinary failure as a refusal', () => {
  // A false positive here would record "nothing was sent" for a write that may
  // have landed, which is the one claim this code must not make by accident.
  expect(isAdmissionRejected(new Error('network down'))).toBe(false)
  expect(isAdmissionRejected(new Error(SIA_ADMISSION_REJECTED))).toBe(false)
  expect(isAdmissionRejected({ name: SIA_ADMISSION_REJECTED })).toBe(false)
  expect(isAdmissionRejected('SiaAdmissionRejected')).toBe(false)
  expect(isAdmissionRejected(undefined)).toBe(false)
})
