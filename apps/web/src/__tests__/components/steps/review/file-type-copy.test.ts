import { expect, it } from 'vitest'
import type {
  ByteSize,
  FileResource,
  PlannedFileMetadata
} from '@sozos/contracts'
import {
  describeReviewedType,
  readableFileType
} from '@/components/steps/review/file-type-copy'

/**
 * The three bases are three different claims, and the mismatch is a fourth.
 *
 * A person reads these sentences to decide whether to copy a file, so the tests are
 * about what each sentence asserts.
 */

function file(mimeType = 'image/png'): FileResource {
  return {
    id: 'file',
    name: 'photo',
    path: '/photo',
    parentId: 'root',
    size: 5 as ByteSize,
    modifiedTime: 1,
    mimeType
  }
}

function output(
  overrides: Partial<PlannedFileMetadata> = {}
): PlannedFileMetadata {
  return {
    path: '/photo',
    name: 'photo',
    type: 'image/png',
    typeBasis: 'signature',
    timeBasis: 'source',
    ...overrides
  } as PlannedFileMetadata
}

it('says the bytes were read when the signature decided the type', () => {
  const copy = describeReviewedType(output(), file())
  expect(copy.text).toBe('This looks like a PNG image.')
  expect(copy.needsAttention).toBe(false)
})

it('says the drive was believed when only its label decided the type', () => {
  expect(
    describeReviewedType(output({ typeBasis: 'reported' }), file()).text
  ).toBe('Your drive lists this as a PNG image.')
})

it('says the name was a guess when nothing else decided the type', () => {
  expect(
    describeReviewedType(output({ typeBasis: 'extension' }), file()).text
  ).toBe('The file name suggests a PNG image.')
})

it('separates a mismatch from a match, and names which answer wins', () => {
  const mismatch = describeReviewedType(
    output(),
    file('application/octet-stream')
  )
  expect(mismatch.text).toBe(
    'This looks like a PNG image. Your drive describes it differently. Sozos will use the type found in the file.'
  )
  expect(mismatch.needsAttention).toBe(true)

  // The same bytes and the same drive label agree, so there is nothing to warn about.
  expect(describeReviewedType(output(), file('image/png')).needsAttention).toBe(
    false
  )
})

it('flags a file whose date will come from the import rather than the file', () => {
  const copy = describeReviewedType(
    output({ timeBasis: 'import-time' }),
    file()
  )
  expect(copy.text).toContain(
    'The original date isn’t available. Sozos will use the import date.'
  )
  expect(copy.needsAttention).toBe(true)
})

it('names a type it could not work out, without pretending the file is unusable', () => {
  const copy = describeReviewedType(
    output({ typeBasis: 'unknown', type: 'application/octet-stream' }),
    file('application/zip')
  )
  expect(copy.text).toBe(
    'The file type isn’t known yet. The file can still be copied.'
  )
  expect(copy.needsAttention).toBe(true)
})

it('reads a media type as something a person would say', () => {
  expect(readableFileType('video/mp4')).toBe('an MP4 video')
  expect(readableFileType('image/jpeg')).toBe('a JPEG image')
  expect(readableFileType('application/pdf')).toBe('a PDF')
  expect(readableFileType('video/webm')).toBe('a video')
  expect(readableFileType('audio/flac')).toBe('an audio file')
  expect(readableFileType('text/plain')).toBe('a text file')
  expect(readableFileType('application/zip')).toBe('a file')
})
