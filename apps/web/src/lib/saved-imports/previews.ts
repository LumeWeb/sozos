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
 * Every root a preview record for this plan may carry.
 *
 * The current commit covers the import and is named by the plan; two older shapes
 * named one item, and one size. All three are read, because a preview written by an
 * older build is still a preview this record owns.
 */
export function previewRoots(checkpoint: TransferCheckpoint): Set<string> {
  const id = checkpoint.plan.id
  return new Set([
    `preview:${id}`,
    ...checkpoint.plan.items.flatMap((item) => [
      `preview:${id}:${item.id}`,
      ...[64, 512].map((size) => `preview:${id}:${item.id}:${size}`)
    ])
  ])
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
  /** Why a preview record could not be read, so a caller can say the same thing. */
  readonly unreadableReason: string | null
}

export async function readPreviewIndex(
  storage: Storage,
  keys: readonly string[]
): Promise<PreviewIndex> {
  const separate = previewStorage(storage)
  const records: StoredPreview[] = []
  let unreadableReason: string | null = null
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
      unreadableReason ??= messageOf(error)
    }
  }
  /* oxlint-enable no-await-in-loop */
  return { records, unreadableReason }
}

/**
 * The preview records one saved import owns.
 *
 * A record is attributed by the root it names, because an older commit wrote one per
 * item and one per size. The listing, the removals and compaction ask this one
 * function, so a shape added to `previewRoots` reaches all three together.
 */
export function ownedPreviews(
  index: PreviewIndex,
  checkpoint: TransferCheckpoint
): readonly StoredPreview[] {
  const roots = previewRoots(checkpoint)
  return index.records.filter((record) =>
    roots.has(record.checkpoint.plan.source.root)
  )
}
