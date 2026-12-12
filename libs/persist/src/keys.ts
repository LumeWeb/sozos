/**
 * Every key a stored record keeps beside its own.
 *
 * A key's text is what makes a record findable, so it is written once here and read
 * from here by the modules that write, delete or scan for it. A key spelled at a call
 * site is a second definition that can drift from the one a scan looks for, and the
 * drift only shows as a record that never clears.
 */

/** The prefix every saved record's own key carries. */
export const RECORD_PREFIX = 'transfer:'

/** The job id a record key names, read back from the key a scan found. */
export const recordIdOf = (key: string): string =>
  key.slice(RECORD_PREFIX.length)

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

/**
 * The root a preview's own plan is named by.
 *
 * A preview is stored under the id of the plan that produced it, and that plan names
 * the record it describes, so a preview key carries its owner: `preview:<record>` for
 * the commit that covers a whole import, and one segment per item and size for the two
 * shapes older builds wrote. A record id carries no separator, which is what makes the
 * first segment an owner rather than a guess, and `planId` refuses an id that would
 * leave it open.
 */
export const PREVIEW_ROOT_PREFIX = 'preview:'

/** The preview root that covers a whole import. */
export const previewRoot = (recordId: string): string =>
  `${PREVIEW_ROOT_PREFIX}${recordId}`

/** The preview root that covers one original, written when both sizes shared a commit. */
export const perItemPreviewRoot = (recordId: string, itemId: string): string =>
  `${previewRoot(recordId)}:${itemId}`

/** The preview root that covers one size, written when every preview was its own commit. */
export const previewSizeRoot = (
  recordId: string,
  itemId: string,
  size: number
): string => `${perItemPreviewRoot(recordId, itemId)}:${size}`

/**
 * The record a stored preview's id names, or null when it names none.
 *
 * The first segment after the root is the owner, because a record id carries no
 * separator; anything after it is an item and a size, which say nothing about who the
 * evidence belongs to.
 */
export function previewOwner(storedId: string): string | null {
  if (!storedId.startsWith(PREVIEW_ROOT_PREFIX)) return null
  const [owner] = storedId.slice(PREVIEW_ROOT_PREFIX.length).split(':')
  return owner ? owner : null
}

/** Whether a stored preview's id names this record and no other. */
export function previewNames(recordId: string, storedId: string): boolean {
  const root = previewRoot(recordId)
  return storedId === root || storedId.startsWith(`${root}:`)
}
