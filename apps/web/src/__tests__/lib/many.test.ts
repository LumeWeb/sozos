import { expect, it } from 'vitest'
import { many, plural } from '@/lib/many'

it('agrees with its count', () => {
  expect(many(0, 'file')).toBe('0 files')
  expect(many(1, 'file')).toBe('1 file')
  expect(many(2, 'file')).toBe('2 files')
})

it('takes two spellings when the phrase carries a verb', () => {
  expect(plural(1, 'importable file is', 'importable files are')).toBe(
    '1 importable file is'
  )
  expect(plural(3, 'importable file is', 'importable files are')).toBe(
    '3 importable files are'
  )
})

it('counts zero as plural', () => {
  expect(plural(0, 'conflict stays', 'conflicts stay')).toBe('0 conflicts stay')
})
