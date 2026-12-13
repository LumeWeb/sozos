import { expect, it } from 'vitest'
import { Decision } from '@sozos/contracts'
import { chosenLists, chosenListsFor } from '@/components/steps/review/choices'

/**
 * What one file's answer saves.
 *
 * A file holds one answer, so pressing a second answer has to take the path out of
 * the first list. A path left in two lists is a review the destination refuses: it
 * cannot be skipped and replaced at once, and the screen would keep showing the
 * answer nobody pressed.
 */

const current = {
  skipped: ['/a'],
  versioned: ['/b'],
  replaced: ['/c']
}

it('moves a path from the answer it had to the answer it was given', () => {
  expect(chosenLists(Decision.Replace, '/a', current)).toEqual({
    skips: [],
    versions: ['/b'],
    replacements: ['/c', '/a']
  })
  expect(chosenLists(Decision.Skip, '/c', current)).toEqual({
    skips: ['/a', '/c'],
    versions: ['/b'],
    replacements: []
  })
})

it('clears a path from every list when the choice is taken back', () => {
  expect(chosenLists(Decision.None, '/a', current)).toEqual({
    skips: [],
    versions: ['/b'],
    replacements: ['/c']
  })
})

it('keeps one entry when the same answer is pressed twice', () => {
  expect(chosenLists(Decision.Skip, '/a', current).skips).toEqual(['/a'])
})

it('answers a folder in one pass, not one path at a time', () => {
  // The same answer for every path a folder holds: each list is built once from the
  // folder's paths, so a 1,204-file folder is one pass rather than 1,204 rebuilds.
  expect(chosenListsFor(Decision.Replace, ['/x/1', '/x/2'], current)).toEqual({
    skips: ['/a'],
    versions: ['/b'],
    replacements: ['/c', '/x/1', '/x/2']
  })
  expect(chosenListsFor(Decision.Skip, ['/c'], current)).toEqual({
    skips: ['/a', '/c'],
    versions: ['/b'],
    replacements: []
  })
})
