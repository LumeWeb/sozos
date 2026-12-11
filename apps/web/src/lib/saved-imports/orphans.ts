import { getLogger } from '@logtape/logtape'
import type { Storage } from 'unstorage'
import {
  isPreviewKey,
  PREVIEW_ROOT_PREFIX,
  previewId,
  previewOwner,
  RECORD_PREFIX,
  removeStoredCheckpoint
} from '@sozos/persist'
import { messageOf } from '@sozos/contracts'
import { browserJobLease } from '@sozos/transfer'
import { previewStorage } from '../thumbnail-jobs'

/**
 * Preview journals nothing can name any more.
 *
 * A removal deletes a record before the journals it wrote, so a removal interrupted
 * between the two leaves journals that no listing reaches: the listing enumerates the
 * records, and every route that removes evidence starts from a row. They still cost a
 * read on every listing and every pass, so the pass that keeps the store honest
 * collects them.
 *
 * The ownership question is the same one attribution asks, answered from the key
 * alone: the first segment after the preview root is the record. A journal whose
 * owner is still listed is evidence, and a journal whose owner holds a lease belongs
 * to a run that may not have written its record yet, so it is not an orphan either.
 */
const log = getLogger(['sozos', 'persist'])

/** The ids this sweep removed, so a caller can report what a pass did. */
export async function collectOrphanPreviews(
  storage: Storage,
  keys: readonly string[]
): Promise<readonly string[]> {
  const live = new Set(
    keys
      .filter((key) => key.startsWith(RECORD_PREFIX))
      .map((key) => key.slice(RECORD_PREFIX.length))
  )
  // The journals' own keys, in the namespace the removal sees, so a sweep of many
  // journals costs one listing rather than one per journal.
  // Every key in the preview namespace, so a journal's file list and item records are
  // in the list a removal searches rather than only its header.
  const previewKeys = keys
    .filter((key) => key.startsWith(PREVIEW_ROOT_PREFIX))
    .map((key) => key.slice(PREVIEW_ROOT_PREFIX.length))
  const collected: string[] = []
  /* oxlint-disable no-await-in-loop -- one journal at a time: each removal waits for the lease of the record it names */
  for (const key of keys.filter(isPreviewKey)) {
    const stored = previewId(key)
    const owner = previewOwner(stored)
    if (owner === null || live.has(owner)) continue
    try {
      // The owner's own lease decides whether the record has yet to be written: a
      // run that holds it may be about to list one, so its evidence stays.
      await browserJobLease.withExclusive(owner, async (held) => {
        held.assertHeld()
        await removeStoredCheckpoint(
          previewStorage(storage),
          stored,
          previewKeys
        )
        collected.push(owner)
        log.info('removed a preview journal {id} whose record is gone', {
          id: stored
        })
      })
    } catch (error) {
      log.debug('kept preview journal {id}: {message}', {
        id: stored,
        message: messageOf(error)
      })
    }
  }
  /* oxlint-enable no-await-in-loop */
  return collected
}
