import { expect, it } from 'vitest'
import { reviewedChildPath } from '@sozos/contracts'
import { siaDisplayedPath } from '../inventory'

/**
 * One promise: a path the review accepted is the path the destination shows, or the
 * review refuses it and says why. A path that is quietly rewritten between the two
 * is a path nobody reviewed.
 *
 * Every name here is synthetic; none comes from a person's drive.
 */
const NAMES = [
  'photo.jpeg',
  '写真.jpeg',
  '~draft.txt',
  '100% done.bin',
  'a&b (copy).zip',
  '🐦 birdsong.mp3',
  'tab\there.txt',
  'back\\slash.txt',
  'two/segments.txt'
]

// A folder name people actually end up with. An empty name cannot be created, a
// segment longer than the destination's limit cannot be kept, and a name of dots is
// the same shape as a name of spaces: none of them are worth a case of their own.
const FOLDERS = ['Trip', '写真', ' ', 'a\tb', 'cafe\u0301']

for (const name of NAMES)
  it(`${JSON.stringify(name)} is either stored exactly or refused`, () => {
    let reviewed: string
    try {
      reviewed = reviewedChildPath('', name)
    } catch (cause) {
      // Refused is a promise kept, as long as the refusal says what is wrong.
      expect((cause as Error).message).toMatch(/ambiguous|unsupported/i)
      return
    }
    expect(siaDisplayedPath(reviewed)).toBe(reviewed)
  })

for (const folder of FOLDERS)
  it(`a file inside ${JSON.stringify(folder)} is either stored exactly or refused`, () => {
    let reviewed: string
    try {
      reviewed = reviewedChildPath(folder, 'notes.txt')
    } catch (cause) {
      expect((cause as Error).message).toMatch(/ambiguous|unsupported/i)
      return
    }
    expect(siaDisplayedPath(reviewed)).toBe(reviewed)
  })
