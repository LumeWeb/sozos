import { getLogger } from '@logtape/logtape'
import type { Storage } from 'unstorage'
import {
  messageOf,
  type TransferCheckpoint,
  SelectionKind,
  OUTCOME
} from '@sozos/contracts'
import {
  isPreviewKey,
  previewId,
  previewNames,
  RECORD_PREFIX,
  recordIdOf,
  headerKey,
  readStoredCheckpoint,
  recordConfirmedCopies,
  type ConfirmedCopy
} from '@sozos/persist'
import { browserJobLease } from '@sozos/transfer'
import { collectOrphanPreviews } from './orphans'
import { readPreviewIndex } from './previews'
import { terminal } from './record'
import { removable, removeJournal } from './removal'

/**
 * Turning finished records into the confirmations they earned.
 *
 * The pass runs the same proof a person's forget must pass, writes the confirmations
 * before it deletes anything, and queues with any other pass in this page so two tabs
 * cannot each report a record the other is removing.
 */
const log = getLogger(['sozos', 'persist'])

/** The confirmation a finished import leaves behind once its journal is gone. */
function confirmations(
  checkpoint: TransferCheckpoint,
  confirmedAt: number
): ConfirmedCopy[] {
  return checkpoint.plan.items.flatMap((item) => {
    if (
      item.selection.kind !== SelectionKind.File ||
      item.outcome?.kind !== OUTCOME.committed
    )
      return []
    const file = item.selection.file
    return [
      {
        fileId: file.id,
        path: file.path,
        size: file.size,
        modifiedTime: file.modifiedTime,
        revision: file.revision ?? null,
        converted: !!file.converted,
        confirmedAt
      }
    ]
  })
}

/**
 * The last compaction pass in this page.
 *
 * React mounts an effect twice and a refresh can land during startup, so two
 * passes routinely start together. They must not race: the second would find the
 * records the first is deleting and publish them as still here, and the screen
 * would advertise an import that has already gone. Passes therefore queue.
 */
let lastPass: Promise<unknown> = Promise.resolve()

/**
 * Compact every finished import into the confirmations it earned, then remove
 * the journal. Returns the ids that are still records afterwards, which is the
 * only list a caller may publish.
 *
 * Compaction forgets and keeps the confirmations: it runs the same proof a person's
 * forget must pass, so a background pass discards no record that could still be
 * checked. Confirmations are written before anything is deleted, so
 * an interrupted pass leaves the record in place and simply runs again. A job
 * another pass or tab holds is not reported back as remaining: whoever holds the
 * lock is already deciding its fate, and listing it again would tell a person
 * about a record that is about to disappear.
 */
export function compactFinishedImports(storage: Storage): Promise<string[]> {
  const pass = lastPass.then(
    () => runPass(storage),
    () => runPass(storage)
  )
  lastPass = pass.catch(() => {})
  return pass
}

async function runPass(storage: Storage): Promise<string[]> {
  const remaining: string[] = []
  let cleared = 0
  let deferred = 0
  let failed = 0
  const keys = (await storage.getKeys()).filter((key) =>
    key.startsWith(RECORD_PREFIX)
  )
  /* oxlint-disable no-await-in-loop -- one job at a time: each is re-read and deleted under its own lock */
  for (const key of keys) {
    const id = recordIdOf(key)
    let seen: TransferCheckpoint | null
    try {
      seen = await readStoredCheckpoint(storage, id)
    } catch (error) {
      // An unreadable record is not finished, and cannot prove that it is.
      log.debug('compaction keeps {id}: it cannot be read: {message}', {
        id,
        message: messageOf(error)
      })
      remaining.push(id)
      continue
    }
    if (!seen) {
      // Another tab's removal landed between the keys this pass listed and the
      // record it judged. The record is gone, so publishing it would tell a person
      // about an import that has already left the browser.
      log.debug('compaction found {id} gone before it judged it', { id })
      continue
    }
    let finished: boolean
    try {
      finished = await terminal(storage, seen)
    } catch (error) {
      // A record whose finishedness cannot be answered is not finished, and one
      // failed read is no reason to end the pass and lose every record after it.
      log.warning('compaction cannot judge {id}: {message}', {
        id,
        message: messageOf(error)
      })
      remaining.push(id)
      continue
    }
    if (!finished) {
      log.debug('compaction keeps {id}: it is not a finished copy', {
        id,
        status: seen.status,
        mechanism: seen.plan.mechanism
      })
      remaining.push(id)
      continue
    }
    let removed = false
    let entered = false
    try {
      await browserJobLease.withExclusive(id, async (held) => {
        entered = true
        // Re-read under the same per-job lock as writes: the record this pass saw may
        // be stale, and list state does not authorize deletion.
        const checkpoint = await readStoredCheckpoint(storage, id)
        if (!checkpoint) {
          // Another tab removed it while this pass waited for the lock. It is not a
          // record afterwards, so it is not reported back as one.
          log.debug('compaction found {id} gone under its own lock', { id })
          removed = true
          return
        }
        if (!(await terminal(storage, checkpoint))) return
        // Preview generation writes under its own lease, so a journal can land after
        // this pass listed the store and before this record's lock is taken. Evidence
        // from before the lock cannot say what a preview holds now, so the record's
        // own journals are read once more inside it — its own, because another
        // record's journal says nothing about this one.
        const now = await storage.getKeys()
        const own = await readPreviewIndex(
          storage,
          now.filter(
            (entry) => isPreviewKey(entry) && previewNames(id, previewId(entry))
          )
        )
        const check = await removable(storage, checkpoint, own)
        if (!check.ok) {
          log.debug('compaction keeps {id}: {reason}', {
            id,
            reason: check.reason
          })
          return
        }
        held.assertHeld()
        const copies = confirmations(checkpoint, checkpoint.savedAt)
        // Nothing was written, so there is nothing to remember: the record is removed,
        // with no empty ledger left behind.
        if (copies.length)
          await recordConfirmedCopies(storage, {
            source: checkpoint.plan.source,
            destination: checkpoint.plan.destination,
            copies
          })
        held.assertHeld()
        await removeJournal(storage, checkpoint, check.children)
        removed = true
        cleared += 1
      })
    } catch (error) {
      if (!entered) {
        // The lock was not taken, so this pass never judged the record: a live
        // writer or another tab's cleanup is deciding its fate, and no Web Locks at
        // all means nothing can. It stays out of `remaining` for that reason, and it
        // is counted here or the summary reads as though it never existed.
        deferred += 1
        log.debug('compaction left {id} for another pass: {message}', {
          id,
          message: messageOf(error)
        })
        continue
      }
      // The body ran, so the failure is this pass's own. Re-reading the record says
      // whether it is still here to list: `removeJournal` drops the parent key first,
      // so a failure part-way through leaves the record going rather than staying.
      failed += 1
      log.warning('compaction could not finish {id}: {message}', {
        id,
        message: messageOf(error)
      })
      try {
        if (await storage.hasItem(headerKey(id))) remaining.push(id)
      } catch {
        // A store that just failed a removal can fail a read too. The record is not
        // this pass's to drop from the list, and one failed read is no reason to end
        // the pass and lose every record after it.
        remaining.push(id)
      }
      continue
    }
    if (!removed) remaining.push(id)
  }
  /* oxlint-enable no-await-in-loop */
  // A removal deletes the record before the journals it wrote, so a removal that
  // stopped between the two leaves evidence nothing can name again. The pass that is
  // already reading this store collects it.
  let swept: readonly string[] = []
  try {
    swept = await collectOrphanPreviews(storage, await storage.getKeys())
  } catch (error) {
    // The records above are the pass's answer, and a store that fails this scan has
    // not made them wrong.
    log.debug('compaction could not collect orphaned previews: {message}', {
      message: messageOf(error)
    })
  }
  log.info(
    'compaction removed {cleared} record(s), kept {kept}, deferred {deferred}, and failed on {failed}',
    { cleared, kept: remaining.length, deferred, failed }
  )
  if (swept.length)
    log.info('compaction collected {swept} orphaned preview journal(s)', {
      swept: swept.length
    })
  return remaining
}
