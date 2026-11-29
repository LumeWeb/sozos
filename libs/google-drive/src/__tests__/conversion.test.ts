import { expect, it } from 'vitest'
import {
  conversionFor,
  EXPORT_LIMIT_BYTES,
  workspaceLabel
} from '../conversion'

it('states the file each exportable Workspace type becomes', () => {
  // Google's own export decides the format, so these pairs describe the bytes the
  // destination receives.
  expect(
    [
      'application/vnd.google-apps.document',
      'application/vnd.google-apps.spreadsheet',
      'application/vnd.google-apps.presentation',
      'application/vnd.google-apps.drawing',
      'application/vnd.google-apps.script'
    ].map((mimeType) => {
      const conversion = conversionFor(mimeType)!
      return [conversion.suffix, conversion.mimeType]
    })
  ).toEqual([
    [
      '.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ],
    [
      '.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ],
    [
      '.pptx',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    ],
    ['.png', 'image/png'],
    ['.json', 'application/vnd.google-apps.script+json']
  ])
})

it('has no conversion for a type it does not convert', () => {
  expect(conversionFor('application/pdf')).toBeUndefined()
  expect(conversionFor('application/vnd.google-apps.form')).toBeUndefined()
})

it('names a Workspace type it will not export, so the skip can be explained', () => {
  expect(workspaceLabel('application/vnd.google-apps.form')).toBe('Google Form')
  expect(workspaceLabel('application/vnd.google-apps.shortcut')).toBe(
    'Drive shortcut'
  )
  expect(workspaceLabel('application/vnd.google-apps.unknown')).toBe(
    'Google Workspace item'
  )
})

it('bounds every conversion by the limit Google enforces', () => {
  expect(EXPORT_LIMIT_BYTES).toBe(10 * 1024 * 1024)
})
