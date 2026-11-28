/**
 * Which Google Workspace documents this source materializes, and as what.
 *
 * `files.export` converts a document to the format you ask for, so the
 * conversion is Google's. The 10 MB cap is Google's too: an export larger than
 * that fails with `exportSizeLimitExceeded`, so a conversion's size is
 * a planning bound until it is measured.
 */
export interface WorkspaceConversion {
  /** Suffix the converted file carries, including the dot. */
  suffix: string
  /** MIME type of the bytes Google produces. */
  mimeType: string
  /** Short human name of the document type. */
  label: string
}

const CONVERSIONS: Readonly<Record<string, WorkspaceConversion>> = {
  'application/vnd.google-apps.document': {
    suffix: '.docx',
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    label: 'Google Doc'
  },
  'application/vnd.google-apps.spreadsheet': {
    suffix: '.xlsx',
    mimeType:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    label: 'Google Sheet'
  },
  'application/vnd.google-apps.presentation': {
    suffix: '.pptx',
    mimeType:
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    label: 'Google Slides presentation'
  },
  'application/vnd.google-apps.drawing': {
    suffix: '.png',
    mimeType: 'image/png',
    label: 'Google Drawing'
  },
  'application/vnd.google-apps.script': {
    suffix: '.json',
    mimeType: 'application/vnd.google-apps.script+json',
    label: 'Apps Script project'
  }
}

/** Google refuses to export more than this, so it bounds every conversion. */
export const EXPORT_LIMIT_BYTES = 10 * 1024 * 1024

export function conversionFor(
  mimeType: string
): WorkspaceConversion | undefined {
  return CONVERSIONS[mimeType]
}

const NAMES: Readonly<Record<string, string>> = {
  'application/vnd.google-apps.form': 'Google Form',
  'application/vnd.google-apps.site': 'Google Site',
  'application/vnd.google-apps.jam': 'Google Jamboard',
  'application/vnd.google-apps.map': 'Google My Map',
  'application/vnd.google-apps.shortcut': 'Drive shortcut',
  'application/vnd.google-apps.fusiontable': 'Fusion Table',
  'application/vnd.google-apps.photo': 'Google Photos item',
  'application/vnd.google-apps.vid': 'Google Vids project'
}

/** What to call a Workspace type Drive will not export, so the skip can be explained. */
export function workspaceLabel(mimeType: string): string {
  return NAMES[mimeType] ?? 'Google Workspace item'
}
