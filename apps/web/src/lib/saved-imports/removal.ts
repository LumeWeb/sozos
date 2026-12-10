import { getLogger } from '@logtape/logtape'
import type { Storage } from 'unstorage'
import {
  messageOf,
  type TransferCheckpoint,
  PlanMechanism
} from '@sozos/contracts'
import {
  PREVIEW_ROOT_PREFIX,
  headerKey,
  isPreviewKey,
  itemPrefix,
  previewConsentKey,
  previewId,
  previewNames,
  previewUnavailablePrefix,
  reviewFinishedKey,
  planKey,
  readStoredCheckpoint,
  removeStoredCheckpoint
} from '@sozos/persist'
import { browserJobLease } from '@sozos/transfer'
import { previewStorage, readPreviewStates } from '../thumbnail-jobs'
import { nothingUnresolved, terminal } from './record'
import {
  lazyPreviewIndex,
  ownedPreviews,
  readPreviewIndex,
  unreadablePreview,
  type PreviewIndex
} from './previews'
import {
  describeSavedImport,
  NO_REMOVAL,
  RemovalAction,
  type Removal
} from './row'

/**
 * The four routes a record leaves by, and the proof each one must pass first.
 *
 * Every removal in the app arrives through `removeSavedImport`, so this is where the
 * route that ran is written down once, and the only place a journal is deleted.
 */
const log = getLogger(['sozos', 'persist'])

/**
 * Remove a record the app cannot act on.
 *
 * A record the list calls unreadable cannot prove it holds no unresolved write, so
 * it cannot be cancelled or forgotten through the normal routes, and a row that
 * refuses everything stays forever. This removes only the local record; it touches
 * neither Sia nor the source account. It refuses as soon as the record becomes one
 * the app can act on, so it cannot be used to skip the proof the other routes
 * need.
 */
export async function discardUnreadableImport(
  storage: Storage,
  id: string
): Promise<void> {
  if (!id) throw new Error('Choose a saved import to remove')
  await browserJobLease.withExclusive(id, async (held) => {
    // The list and the press ask one question, so the answer the person saw is the
    // answer the press acts on.
    const row = await describeSavedImport(
      storage,
      id,
      lazyPreviewIndex(storage, await storage.getKeys())
    )
    if (row) {
      const removal = row.removal
      if (removal.kind !== RemovalAction.Discard)
        throw new Error(
          removal.kind === 'none' && removal.why === NO_REMOVAL.Undescribed
            ? 'This record could not be described. Reload the saved imports and try again'
            : 'This record can be read. Cancel it or forget it instead of removing it unread'
        )
    } else
      // There is no row to refuse, and the keys the record left are still this
      // job's. A removal that stopped after the header leaves a file list, item
      // records and a consent that no other route can reach, and a consent left
      // behind still reads as one that was given.
      log.debug('discarding what {id} left: its record has already gone', {
        id
      })
    held.assertHeld()
    const prefix = itemPrefix(id)
    const keys = await storage.getKeys()
    /* oxlint-disable no-await-in-loop -- one store read per key: the rows are built from each answer in turn */
    for (const key of keys) {
      if (
        key === headerKey(id) ||
        key === planKey(id) ||
        key.startsWith(prefix) ||
        key === previewConsentKey(id) ||
        key === reviewFinishedKey(id) ||
        key.startsWith(previewUnavailablePrefix(id)) ||
        // A preview journal this record wrote is read on every listing and every
        // pass, and nothing else will ever name the key again.
        (isPreviewKey(key) && previewNames(id, previewId(key)))
      ) {
        {
          // A preview journal's file list and item records are reachable only through
          // its own key, which names the record it describes, so the whole journal goes
          // with it, contents first: a removal that stops halfway then leaves a journal
          // that refuses to load rather than keys nothing can name. They come from the
          // keys this pass already listed, so a removal does not rescan the store once
          // per journal.
          if (isPreviewKey(key)) {
            const owner = previewId(key)
            const plan = `${PREVIEW_ROOT_PREFIX}${planKey(owner)}`
            const items = `${PREVIEW_ROOT_PREFIX}${itemPrefix(owner)}`
            for (const other of keys)
              if (other === plan || other.startsWith(items))
                await storage.removeItem(other)
          }
          await storage.removeItem(key)
        }
      }
    }
    /* oxlint-enable no-await-in-loop */
  })
}

type Removable =
  { ok: true; children: string[] } | { ok: false; reason: string }

/**
 * What still stops this record from leaving the browser: unsettled previews, or
 * preview evidence it cannot read. One definition, used both when a person asks
 * to forget a record and when a finished import is compacted, so a background
 * pass can never be more permissive than the person.
 */
export async function removable(
  storage: Storage,
  checkpoint: TransferCheckpoint,
  index: PreviewIndex
): Promise<Removable> {
  // Evidence that cannot be read cannot prove it holds no unresolved write, and only
  // the evidence that names this record can be evidence about it.
  const unreadable = unreadablePreview(index, checkpoint.plan.id)
  if (unreadable !== null) return { ok: false, reason: unreadable }
  const children: string[] = []
  /* oxlint-disable no-await-in-loop -- one preview at a time, so an unfinished one is named before the next is asked */
  for (const preview of ownedPreviews(index, checkpoint)) {
    if (!(await terminal(storage, preview.checkpoint)))
      return {
        ok: false,
        reason:
          'A preview is unfinished or may have arrived. Check it before forgetting this import'
      }
    children.push(preview.id)
  }
  /* oxlint-enable no-await-in-loop */
  if (
    checkpoint.plan.mechanism === PlanMechanism.Bytes &&
    (await storage.hasItem(previewConsentKey(checkpoint.jobId)))
  ) {
    const previews = await readPreviewStates(storage, checkpoint.plan)
    if (
      Object.values(previews).some((sizes) =>
        Object.values(sizes).some(
          (state) => state === 'waiting' || state === 'needs-checking'
        )
      )
    )
      return {
        ok: false,
        reason:
          'Some image previews still need checking before forgetting this import'
      }
  }
  return { ok: true, children }
}

/**
 * Remove a record's journal and its linked local evidence. The parent goes first: if
 * cleanup is interrupted, the remaining derivatives are orphaned evidence.
 */
export async function removeJournal(
  storage: Storage,
  checkpoint: TransferCheckpoint,
  children: readonly string[]
): Promise<void> {
  const id = checkpoint.jobId
  const separate = previewStorage(storage)
  await removeStoredCheckpoint(storage, id)
  /* oxlint-disable no-await-in-loop -- one preview read per child, so an unreadable one is marked */
  for (const childId of children)
    await removeStoredCheckpoint(separate, childId)
  /* oxlint-enable no-await-in-loop */
  /* oxlint-disable no-await-in-loop -- one preview read per item, so an unreadable one is marked */
  for (const item of checkpoint.plan.items)
    await storage.removeItem(previewUnavailablePrefix(id) + item.id)
  /* oxlint-enable no-await-in-loop */
  await storage.removeItem(previewConsentKey(id))
  await storage.removeItem(reviewFinishedKey(id))
}

/** Cancel only work whose journal proves no unfinished file was ever written. */
export async function cancelSavedImport(
  storage: Storage,
  id: string
): Promise<void> {
  if (!id) throw new Error('Choose a saved import to cancel')
  await browserJobLease.withExclusive(id, async (held) => {
    const checkpoint = await readStoredCheckpoint(storage, id)
    if (!checkpoint || !nothingUnresolved(checkpoint))
      throw new Error(
        'A file in this import may have been written. Keep it to check the outcome before removing it'
      )
    if (await terminal(storage, checkpoint))
      throw new Error(
        'This import already finished. Forget the local record instead of cancelling it'
      )
    const index = await readPreviewIndex(storage, await storage.getKeys())
    // A preview that will not read cannot prove it holds no unresolved write, so it
    // refuses this route exactly as it refuses forgetting one.
    const unreadable = unreadablePreview(index, id)
    if (unreadable !== null) throw new Error(unreadable)
    const children: string[] = []
    /* oxlint-disable no-await-in-loop -- one preview at a time, so an unfinished one is named before the next is asked */
    for (const preview of ownedPreviews(index, checkpoint)) {
      if (
        !(await terminal(storage, preview.checkpoint)) &&
        !nothingUnresolved(preview.checkpoint)
      )
        throw new Error(
          'This import has preview records that still need checking. Keep it to check the results before removing it'
        )
      children.push(preview.id)
    }
    /* oxlint-enable no-await-in-loop */
    held.assertHeld()
    await removeJournal(storage, checkpoint, children)
  })
}

/** Only terminal browser records can be forgotten. Neither remote account is touched. */
export async function forgetSavedImport(
  storage: Storage,
  id: string
): Promise<void> {
  if (!id) throw new Error('Choose a saved import to forget')
  await browserJobLease.withExclusive(id, async (held) => {
    // Re-read under the same per-job lock as writes. List state does not authorize deletion.
    const checkpoint = await readStoredCheckpoint(storage, id)
    if (!checkpoint || !(await terminal(storage, checkpoint)))
      throw new Error(
        'This saved import still needs checking or has files to import'
      )
    const check = await removable(
      storage,
      checkpoint,
      await readPreviewIndex(storage, await storage.getKeys())
    )
    if (!check.ok) throw new Error(check.reason)
    held.assertHeld()
    await removeJournal(storage, checkpoint, check.children)
  })
}

/** What each route is called while it runs, so a report reads as a sentence. */
const DOING: Record<Removal, string> = {
  [RemovalAction.Cancel]: 'cancelling',
  [RemovalAction.Discard]: 'discarding',
  [RemovalAction.Forget]: 'forgetting'
}

/** Which removal a row asked for, applied under the lease that owns it. */
export async function removeSavedImport(
  storage: Storage,
  id: string,
  action: Removal
): Promise<void> {
  // Every removal in the app arrives here, so this is where a record leaving the
  // browser is written down once, with the route that took it.
  const doing = DOING[action]
  try {
    switch (action) {
      case RemovalAction.Cancel:
        await cancelSavedImport(storage, id)
        break
      case RemovalAction.Discard:
        await discardUnreadableImport(storage, id)
        break
      case RemovalAction.Forget:
        await forgetSavedImport(storage, id)
        break
    }
  } catch (error) {
    log.warning('kept saved import {id}: {doing} was refused: {message}', {
      id,
      doing,
      message: messageOf(error)
    })
    throw error
  }
  log.info('removed saved import {id} by {doing}', { id, doing })
}
