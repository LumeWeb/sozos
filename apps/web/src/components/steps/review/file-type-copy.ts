import type { FileResource, PlannedFileMetadata } from '@sozos/contracts'

/**
 * What review learned about a file's type, in words a person can check.
 *
 * The basis matters more than the type. "This looks like a PNG image" means the
 * bytes were read; "your drive lists this as" means the drive was believed;
 * "the file name suggests" means neither. A person deciding whether to copy a file
 * is owed that difference.
 *
 * A disagreement is worth more than a line of explanation: when the bytes and
 * the drive disagree, this returns `needsAttention` so the row can say so in the
 * warning tone, and the sentence names which answer wins.
 */
export interface ReviewedTypeCopy {
  /** One or two sentences, in the order a person needs them. */
  text: string
  /** Something here could make the copy land differently than the drive says. */
  needsAttention: boolean
}

export function readableFileType(type: string): string {
  if (type === 'video/mp4') return 'an MP4 video'
  if (type === 'image/png') return 'a PNG image'
  if (type === 'image/jpeg') return 'a JPEG image'
  if (type === 'application/pdf') return 'a PDF'
  if (type.startsWith('video/')) return 'a video'
  if (type.startsWith('audio/')) return 'an audio file'
  if (type.startsWith('image/')) return 'an image'
  if (type.startsWith('text/')) return 'a text file'
  return 'a file'
}

/** How the review introduces a type, by the evidence that produced it. */
function leadFor(
  basis: PlannedFileMetadata['typeBasis'],
  named: string
): string {
  if (basis === 'signature') return `This looks like ${named}.`
  if (basis === 'reported') return `Your drive lists this as ${named}.`
  if (basis === 'extension') return `The file name suggests ${named}.`
  return 'The file type isn’t known yet. The file can still be copied.'
}

export function describeReviewedType(
  output: PlannedFileMetadata,
  file: FileResource
): ReviewedTypeCopy {
  const named = readableFileType(output.type)
  const lead = leadFor(output.typeBasis, named)

  // The reader decides before the label, because the reader is what the
  // destination receives. Reading the bytes first is what makes that possible.
  const mismatch =
    output.typeBasis === 'signature' &&
    !!file.mimeType &&
    file.mimeType !== output.type

  const dateMissing = output.timeBasis === 'import-time'

  return {
    text: [
      lead,
      mismatch &&
        'Your drive describes it differently. Sozos will use the type found in the file.',
      dateMissing &&
        'The original date isn’t available. Sozos will use the import date.'
    ]
      .filter(Boolean)
      .join(' '),
    needsAttention: mismatch || dateMissing || output.typeBasis === 'unknown'
  }
}
