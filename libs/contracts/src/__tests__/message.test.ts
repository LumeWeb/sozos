import { expect, it } from 'vitest'
import { messageOf } from '../message'

/**
 * The four things a rejection can be, and what each one says.
 *
 * The fallback exists because some call sites know a better sentence than the
 * value they caught; it replaces the whole non-`Error` branch, and these cases pin
 * that an `Error`'s own message still comes through.
 */

it('reads an error by its message', () => {
  expect(messageOf(new Error('the drive refused'))).toBe('the drive refused')
  expect(messageOf(new Error('the drive refused'), 'Could not connect')).toBe(
    'the drive refused'
  )
})

it('reads a thrown string as the message it is', () => {
  expect(messageOf('the drive refused')).toBe('the drive refused')
})

it('stringifies a value that is not an error', () => {
  expect(messageOf(7)).toBe('7')
  expect(messageOf(undefined)).toBe('undefined')
})

it('says the caller’s sentence in place of a value that has none', () => {
  expect(messageOf({}, 'Could not configure this drive')).toBe(
    'Could not configure this drive'
  )
  expect(messageOf(undefined, 'Could not connect the drive')).toBe(
    'Could not connect the drive'
  )
})
