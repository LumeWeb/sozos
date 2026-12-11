import { getLogger } from '@logtape/logtape'
import type { Storage } from 'unstorage'
import { messageOf, type TransferCheckpoint } from '@sozos/contracts'
import { isPreviewKey, previewId, readStoredCheckpoint } from '@sozos/persist'
import { previewStorage } from '../thumbnail-jobs'

/**
 * Which stored previews belong to a saved import, and whether any of them would not
 * read.
 *
 * A preview record is attributed to an import by the root it names, which older
 * commits wrote per item and per size. The roots live here so every caller that
 * deletes, refuses or describes decides from the same set.
 */
const log = getLogger(['sozos', 'persist'])

/**
 * Whether a stored preview's id names this record.
 *
 * A preview is written under the id its own plan carries, which is `preview:<record>`
 * for the commit that covers a whole import, and `preview:<record>:<item>` or
 * `preview:<record>:<item>:<size>` for the two shapes older builds wrote. The record
 * is the first segment in all three, so the id answers this without reading the
 * preview, which is what lets a journal that will not read be attributed to the
 * record it belongs to and to no other.
 */
export function previewNames(recordId: string, storedId: string): boolean {
  return (
    storedId === `preview:${recordId}` ||
    storedId.startsWith(`preview:${recordId}:`)
  )
}

/** One stored preview record, named by the id its key carries. */
export interface StoredPreview {
  readonly id: string
  readonly checkpoint: TransferCheckpoint
}

/**
 * Every preview record this store holds, read once, and the first read that failed.
 *
 * The keys are listed by the caller, so a store that cannot name what it holds fails
 * before a record is described rather than leaving every row reading an empty journal.
 */
export interface PreviewIndex {
  readonly records: readonly StoredPreview[]
  /** The previews that would not read, with the reason each one gave. */
  readonly unreadable: readonly UnreadablePreview[]
}

/** A preview record that would not read, named by the id its key carries. */
export interface UnreadablePreview {
  readonly id: string
  readonly reason: string
}

export async function readPreviewIndex(
  storage: Storage,
  keys: readonly string[]
): Promise<PreviewIndex> {
  const separate = previewStorage(storage)
  const records: StoredPreview[] = []
  const unreadable: UnreadablePreview[] = []
  /* oxlint-disable no-await-in-loop -- one store read per key: each answer is evidence for every row */
  for (const key of keys.filter(isPreviewKey)) {
    const id = previewId(key)
    try {
      const checkpoint = await readStoredCheckpoint(separate, id)
      if (checkpoint) records.push({ id, checkpoint })
    } catch (error) {
      log.warning(
        'preview evidence for a saved import cannot be read: {id}: {message}',
        { id, message: messageOf(error) }
      )
      unreadable.push({ id, reason: messageOf(error) })
    }
  }
  /* oxlint-enable no-await-in-loop */
  return { records, unreadable }
}

/**
 * The preview records one saved import owns.
 *
 * The listing, the removals and compaction ask this one function, so anything a
 * preview id is allowed to be reaches all three together.
 */
export function ownedPreviews(
  index: PreviewIndex,
  checkpoint: TransferCheckpoint
): readonly StoredPreview[] {
  const recordId = checkpoint.plan.id
  const root = `preview:${recordId}`
  return index.records.filter((record) => {
    // The journal names the record it describes in its own source root; the key it is
    // stored under carries a generated job id, so the root is what decides ownership.
    const named = record.checkpoint.plan.source.root
    if (named === root || named.startsWith(`${root}:`)) return true
    return previewNames(recordId, record.id)
  })
}

/**
 * The reason this record cannot prove its previews are settled, or null.
 *
 * Only the previews that name this record count: a journal an older build wrote for
 * another import says nothing about this one, and treating every unreadable journal
 * as this record's would let one damaged file hold every record in the browser.
 */
export function unreadablePreview(
  index: PreviewIndex,
  recordId: string
): string | null {
  return (
    index.unreadable.find((preview) => previewNames(recordId, preview.id))
      ?.reason ?? null
  )
}
