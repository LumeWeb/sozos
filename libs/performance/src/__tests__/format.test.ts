import { expect, it } from 'vitest'
import { formatBytes, formatRate, formatSeconds } from '../format'

it('names a unit for a rate below one byte, instead of leaving it undefined', () => {
  expect(formatBytes(0.5)).toBe('<1 B')
  expect(formatRate(0.5)).toBe('<1 B/s')
  expect(formatBytes(0)).toBe('0 B')
  expect(formatBytes(1)).toBe('1 B')
  expect(formatBytes(1024)).toBe('1.0 kB')
  expect(formatBytes(1024 ** 5)).toBe('1024 TB')
})

it('carries a rounded remainder into the minutes, so sixty seconds is never printed', () => {
  expect(formatSeconds(59.6)).toBe('59.6s')
  expect(formatSeconds(119.6)).toBe('2m 0s')
  expect(formatSeconds(3599.6)).toBe('60m 0s')
  expect(formatSeconds(3599)).toBe('59m 59s')
})
