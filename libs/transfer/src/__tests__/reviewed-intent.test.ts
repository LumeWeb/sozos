import { describe, expect, it } from 'vitest'
import type { ByteSize, FileResource } from '@sozos/contracts'
import { sameReviewedFiles } from '../reviewed-intent'

const stored = (overrides: Partial<FileResource> = {}): FileResource => ({
  id: 'photo',
  name: 'photo.jpg',
  path: '/photo.jpg',
  size: 2048 as ByteSize,
  modifiedTime: 1,
  mimeType: 'image/jpeg',
  parentId: 'root',
  ...overrides
})

const doc = (overrides: Partial<FileResource> = {}): FileResource =>
  stored({
    id: 'doc',
    name: 'Budget.docx',
    path: '/Budget.docx',
    size: (10 * 1024 * 1024) as ByteSize,
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    revision: 'v3',
    converted: { from: 'google-doc', label: 'Google Doc' },
    ...overrides
  })

describe('sameReviewedFiles', () => {
  it('accepts the measured plan for a converted file the person picked at its bound', () => {
    const picked = doc()
    const reviewed = doc({ size: 6553 as ByteSize })
    expect(sameReviewedFiles([picked], [reviewed])).toBe(true)
  })

  it('still notices a stored file whose bytes changed', () => {
    expect(
      sameReviewedFiles([stored()], [stored({ size: 2049 as ByteSize })])
    ).toBe(false)
  })

  it('notices a different converted document behind the same bound', () => {
    expect(sameReviewedFiles([doc()], [doc({ revision: 'v4' })])).toBe(false)
    expect(
      sameReviewedFiles(
        [doc()],
        [doc({ converted: { from: 'google-sheet', label: 'Google Sheet' } })]
      )
    ).toBe(false)
  })

  it('notices a checksum that changed, which can be the only signal a source gives', () => {
    const checksums = [
      { algorithm: 'sha256', value: 'aa', encoding: 'hex' as const }
    ]
    expect(
      sameReviewedFiles(
        [stored({ checksums })],
        [
          stored({
            checksums: [{ algorithm: 'sha256', value: 'bb', encoding: 'hex' }]
          })
        ]
      )
    ).toBe(false)
    // The encoding is part of the value: the same digits in base64 are other bytes.
    expect(
      sameReviewedFiles(
        [stored({ checksums })],
        [
          stored({
            checksums: [
              { algorithm: 'sha256', value: 'aa', encoding: 'base64' }
            ]
          })
        ]
      )
    ).toBe(false)
    expect(
      sameReviewedFiles(
        [stored({ checksums })],
        [stored({ checksums: [...checksums] })]
      )
    ).toBe(true)
  })

  it('compares paths, not just ids, so a rename is a change', () => {
    expect(
      sameReviewedFiles([stored()], [stored({ path: '/moved.jpg' })])
    ).toBe(false)
  })

  it('rejects a selection that lost or gained a file', () => {
    expect(sameReviewedFiles([stored(), doc()], [stored()])).toBe(false)
  })
})
