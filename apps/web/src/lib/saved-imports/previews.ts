import { getLogger } from '@logtape/logtape'
import type { Storage } from 'unstorage'
import { messageOf, type TransferCheckpoint } from '@sozos/contracts'
import { readStoredCheckpoint } from '@sozos/persist'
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

/**
 * The preview records each row is described against, read once per listing.
 *
 * The keys of the preview journal are read by the caller and handed in, so a store
 * that cannot name its keys fails before a row exists rather than leaving every row
 * reading an empty journal as though nothing had ever been previewed.
 */
export function previewEvidence(
  storage: Storage,
  previewKeys: readonly string[]
) {
  let records: TransferCheckpoint[] | undefined
  let unreadable = false
  return {
    unreadable: () => unreadable,
    async linked(checkpoint: TransferCheckpoint) {
      if (!records) {
        // Filled as one answer: a read that fails part-way leaves nothing cached,
        // so the next row asks again instead of reading an empty journal as none.
        const read: TransferCheckpoint[] = []
        const separate = previewStorage(storage)
        /* oxlint-disable no-await-in-loop -- one store read per key: the rows are built from each answer in turn */
        for (const key of previewKeys) {
          const childId = key.slice('preview:transfer:'.length)
          try {
            const child = await readStoredCheckpoint(separate, childId)
            if (child) read.push(child)
          } catch (error) {
            log.warning(
              'preview evidence for a saved import cannot be read: {id}: {message}',
              { id: childId, message: messageOf(error) }
            )
            unreadable = true
          }
        }
        /* oxlint-enable no-await-in-loop */
        records = read
      }
      const roots = previewRoots(checkpoint)
      return records.filter((child) => roots.has(child.plan.source.root))
    }
  }
}

/** The answer every caller reads a record's previews through. */
export type PreviewEvidence = ReturnType<typeof previewEvidence>
