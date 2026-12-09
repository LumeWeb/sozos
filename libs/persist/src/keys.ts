/**
 * Every key a stored record keeps beside its own.
 *
 * A key's text is what makes a record findable, so it is written once here and read
 * from here by the modules that write, delete or scan for it. A key spelled at a call
 * site is a second definition that can drift from the one a scan looks for, and the
 * drift only shows as a record that never clears.
 */

/** The prefix every saved preview record carries. */
export const PREVIEW_PREFIX = 'preview:transfer:'

/** The key a preview record for a job is stored under. */
export const previewKey = (id: string): string => `${PREVIEW_PREFIX}${id}`

/** The job id a preview key names, read back from the key a scan found. */
export const previewId = (key: string): string =>
  key.slice(PREVIEW_PREFIX.length)

export const isPreviewKey = (key: string): boolean =>
  key.startsWith(PREVIEW_PREFIX)

/** The marker a person's finished review leaves, so a review can be resumed as one. */
export const reviewFinishedKey = (id: string): string => `review-finished:${id}`

/** Whether this browser was asked for image previews of this job. */
export const previewConsentKey = (id: string): string => `preview-consent:${id}`

/** The marker an item carries when its preview could not be produced. */
export const previewUnavailablePrefix = (id: string): string =>
  `preview-unavailable:${id}:`
