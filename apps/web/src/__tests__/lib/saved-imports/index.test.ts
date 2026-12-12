import { expect, it } from 'vitest'
import * as savedImports from '@/lib/saved-imports'

it('exposes the routes a screen asks a saved import for, and nothing else', () => {
  // The folder is the boundary: a screen reads the list and asks for a removal, and
  // nothing else about a stored record crosses it.
  expect(Object.keys(savedImports).sort()).toEqual([
    'cancelSavedImport',
    'compactFinishedImports',
    'discardUnreadableImport',
    'forgetSavedImport',
    'listSavedImports',
    'removeSavedImport'
  ])
})
