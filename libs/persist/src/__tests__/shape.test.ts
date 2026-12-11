import { expect, it } from 'vitest'
import { planId } from '../shape'

it('accepts a record id, which carries no separator', () => {
  expect(planId('job_8f21')).toBe(true)
})

it('refuses a record id that could be read as another record’s preview', () => {
  // The first segment after the preview root is the owner, so a separator in an id
  // would let one record’s evidence be judged against another.
  expect(planId('job_8f21:extra')).toBe(false)
  expect(planId('job_8f21:')).toBe(false)
})

it('accepts the preview root a journal is stored under', () => {
  expect(planId('preview:job_8f21')).toBe(true)
  expect(planId('preview:job_8f21:item:64')).toBe(true)
})

it('refuses the preview prefix on its own', () => {
  expect(planId('preview:')).toBe(false)
})

it('refuses a preview id whose owner segment is empty', () => {
  // No record is named by such a key, so a journal stored under it would be read and
  // judged by nothing.
  expect(planId('preview::item')).toBe(false)
  expect(planId('preview::item:64')).toBe(false)
})

it('refuses what is not an id at all', () => {
  expect(planId('')).toBe(false)
  expect(planId(undefined)).toBe(false)
  expect(planId(7)).toBe(false)
})
