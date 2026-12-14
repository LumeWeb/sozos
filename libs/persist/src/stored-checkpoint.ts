/**
 * The only stored transfer layout: one plan record, plus one small record per item,
 * so a save writes what changed.
 *
 * The header holds no counts. Progress and the resume watermark are recomputed from
 * the item records on load, so a crash between two writes cannot produce a
 * checkpoint whose totals disagree with its items.
 *
 * Plan and item records are written before the header, and the header is the commit
 * point. A header can lag its items; it cannot lead them.
 */
import type { Storage } from 'unstorage'
import { RECORD_PREFIX } from './keys'
import {
  ItemState as State,
  isSettledSkip,
  messageOf,
  ExecutionStatus,
  OUTCOME,
  type TransferCheckpoint,
  type TransferPlan,
  type TransferProgress,
  SelectionKind
} from '@sozos/contracts'
import {
  CHECKPOINT_VERSION,
  consistentRun,
  parseTransferCheckpoint,
  parseTransferPlan
} from './checkpoint.js'
import { count, text } from './shape'
// No canonical intent here: it is the whole reviewed plan serialised, which
// would put the plan back in every save. The executing caller compares the
// loaded plan against the intent it reviewed before any work starts.
const HEADER_KEYS = ['version', 'jobId', 'status', 'savedAt']
const MUTABLE_KEYS = [
  'state',
  'error',
  'objectId',
  'receipt',
  'retryCount',
  'retryable',
  'acknowledgedObjectIds',
  'attemptId',
  'outcome'
]
/** Every status a record may name. */
const STATUSES = Object.values(ExecutionStatus)
/** The header key stays the only `transfer:` prefixed key, so existing
 * prefix scans (saved imports, thumbnails) keep seeing exactly one per job. */
export const headerKey = (id: string): string => `${RECORD_PREFIX}${id}`
export const planKey = (id: string): string => `transfer-plan:${id}`
export const itemPrefix = (id: string): string => `transfer-item:${id}:`
const itemKey = (id: string, index: number): string =>
  `${itemPrefix(id)}${String(index).padStart(8, '0')}`

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function exact(
  value: unknown,
  allowed: string[]
): value is Record<string, unknown> {
  return (
    record(value) && Object.keys(value).every((key) => allowed.includes(key))
  )
}
function unreadable(message: string): Error {
  return new Error(`${message}. Your saved data was not changed.`)
}

/** The reviewed part of the plan. Per-run mutations live in item records. */
export function storedPlan(plan: TransferPlan): TransferPlan {
  const snapshot = structuredClone(plan)
  for (const item of snapshot.items) {
    // A settled skip is part of the reviewed selection, not a value a run produced:
    // the collision the person chose and the file the source would not open both stay
    // exactly as the review recorded them. Clearing them would offer the refused file
    // to a resume and would leave the plan's own total describing files it no longer
    // names.
    if (isSettledSkip(item)) continue
    for (const key of MUTABLE_KEYS)
      delete (item as unknown as Record<string, unknown>)[key]
    item.state = State.Pending
    item.retryCount = 0
  }
  return snapshot
}

/** Only what a run changes. Reviewed selections stay in the plan record. */
export function itemRecord(
  item: TransferPlan['items'][number]
): Record<string, unknown> {
  const source = item as unknown as Record<string, unknown>
  const out: Record<string, unknown> = {
    state: item.state,
    retryCount: item.retryCount
  }
  for (const key of MUTABLE_KEYS) {
    if (key === 'state' || key === 'retryCount') continue
    if (source[key] !== undefined) out[key] = structuredClone(source[key])
  }
  return out
}

/** Writers validate the record they produce; readers validate the whole
 * envelope, so a bad record still cannot load. */
export function parseItemRecord(input: unknown): Record<string, unknown> {
  if (
    !exact(input, MUTABLE_KEYS) ||
    !Object.values(State).includes(input.state as State) ||
    !count(input.retryCount) ||
    (input.attemptId !== undefined && !text(input.attemptId)) ||
    (input.objectId !== undefined && !text(input.objectId)) ||
    (input.error !== undefined && typeof input.error !== 'string') ||
    (input.retryable !== undefined && typeof input.retryable !== 'boolean') ||
    (input.acknowledgedObjectIds !== undefined &&
      (!Array.isArray(input.acknowledgedObjectIds) ||
        !input.acknowledgedObjectIds.every(text) ||
        new Set(input.acknowledgedObjectIds).size !==
          input.acknowledgedObjectIds.length)) ||
    (input.receipt !== undefined &&
      (!exact(input.receipt, ['metadataId', 'contentHash']) ||
        typeof input.receipt.contentHash !== 'string' ||
        !/^sha256:[a-f0-9]{64}$/.test(input.receipt.contentHash))) ||
    (input.outcome !== undefined &&
      (!exact(
        input.outcome,
        record(input.outcome) &&
          input.outcome.kind === OUTCOME.knownNotCommitted
          ? ['kind', 'reason']
          : ['kind']
      ) ||
        !Object.values(OUTCOME).includes(
          String(
            (input.outcome as Record<string, unknown>).kind
          ) as (typeof OUTCOME)[keyof typeof OUTCOME]
        ))) ||
    !consistentRun(input)
  )
    throw new Error('Invalid transfer item record')
  return structuredClone(input)
}

export interface StoredCheckpointWrite {
  status: ExecutionStatus
  /** Defaults to now; fixtures set it to keep relative order stable. */
  savedAt?: number
  plan: TransferPlan
  /** Write the immutable plan record. Required once per job. */
  writePlan?: boolean
  /** Item indexes changed since the previous save. */
  dirty?: readonly number[]
}

export async function writeStoredCheckpoint(
  storage: Storage,
  write: StoredCheckpointWrite
): Promise<void> {
  const id = write.plan.id
  if (write.writePlan) {
    parseTransferPlan(write.plan)
    await storage.setItem(planKey(id), storedPlan(write.plan))
  }
  // One record at a time, in order: the header that follows is the commit
  // point, so a half-written set of items must not look finished.
  for (const index of write.dirty ?? []) {
    const item = write.plan.items[index]
    if (!item) throw new Error('Saved import is missing an entry')
    // oxlint-disable-next-line no-await-in-loop
    await storage.setItem(itemKey(id, index), parseItemRecord(itemRecord(item)))
  }
  await storage.setItem(headerKey(id), {
    version: CHECKPOINT_VERSION,
    jobId: id,
    status: write.status,
    savedAt: write.savedAt ?? Date.now()
  })
}

function progressFor(plan: TransferPlan): TransferProgress {
  const committed = plan.items.filter(
    (item) => item.outcome?.kind === OUTCOME.committed
  )
  return {
    completedCount: committed.length,
    failedCount: plan.items.filter((item) => item.state === State.Failed)
      .length,
    skippedCount: plan.items.filter((item) => item.state === State.Skipped)
      .length,
    pendingCount: plan.items.filter(
      (item) => item.state === State.Pending || item.state === State.InProgress
    ).length,
    unknownCount: plan.items.filter(
      (item) =>
        item.state === State.Failed && item.outcome?.kind === OUTCOME.unknown
    ).length,
    bytesTransferred: committed.reduce(
      (total, item) =>
        total +
        (item.selection.kind === SelectionKind.File
          ? item.selection.file.size
          : 0),
      0
    ),
    totalBytes: plan.totalSize,
    transferRate: 0
  }
}

/** Compose the stored records into the envelope every consumer already reads.
 * Returns null only when nothing is stored for this job. */
export async function readStoredCheckpoint(
  storage: Storage,
  id: string,
  // The keys the caller already listed. A listing that reads many records then reads
  // the store once, while the disagreement between a store and its plan is still
  // caught, which deriving the entry keys from the plan would miss.
  keys?: readonly string[]
): Promise<TransferCheckpoint | null> {
  const header = await storage.getItem<unknown>(headerKey(id))
  if (header === null) return null
  if (!(record(header) && header.version === CHECKPOINT_VERSION))
    // One format, one number. A different number is a record from another build,
    // and guessing at it would mean reading a record this build cannot check.
    throw unreadable(
      'Invalid saved import: this record was written by a different version'
    )
  if (
    !exact(header, HEADER_KEYS) ||
    header.jobId !== id ||
    !STATUSES.includes(header.status as ExecutionStatus) ||
    typeof header.savedAt !== 'number' ||
    !Number.isFinite(header.savedAt)
  )
    throw unreadable('Invalid saved import header')

  const stored = await storage.getItem<unknown>(planKey(id))
  if (stored === null) throw unreadable('Saved import is missing its file list')
  try {
    parseTransferPlan(stored)
  } catch (error) {
    // Composing a plan that failed its own checks would dereference whatever the
    // record happens to hold, so the failure is reported where it is found.
    throw unreadable(
      `Invalid saved import: ${messageOf(error, 'unreadable record')}`
    )
  }
  const plan = structuredClone(stored) as TransferPlan

  const prefix = itemPrefix(id)
  const itemKeys = new Set(
    (keys ?? (await storage.getKeys())).filter((key) => key.startsWith(prefix))
  )
  // The plan says how many entries this record has, so an entry written after the
  // caller listed the store is still read: a snapshot alone would compose a plan from
  // entries that have since been written, and the record would read as inconsistent.
  for (let index = 0; index < plan.items.length; index += 1)
    itemKeys.add(itemKey(id, index))
  // All in flight together: a resumable job can carry thousands of items, and one
  // await per record turns that into one IndexedDB round trip per item.
  const entries = await Promise.all(
    [...itemKeys].map(async (key) => {
      const index = Number(key.slice(prefix.length))
      if (!Number.isSafeInteger(index) || index < 0)
        throw unreadable('Invalid saved import entry')
      const storedEntry = await storage.getItem<unknown>(key)
      // A plan names every entry it has, and an entry with no record yet is an entry
      // that has not started, not one whose outcome was lost.
      if (storedEntry === null || storedEntry === undefined) return null
      return [index, parseItemRecord(storedEntry)] as const
    })
  )
  const mutations = new Map<number, Record<string, unknown>>(
    entries.filter((entry) => entry !== null)
  )

  const items = plan.items.map((item, index) => {
    const mutation = mutations.get(index)
    return mutation
      ? { ...structuredClone(item), ...structuredClone(mutation) }
      : structuredClone(item)
  }) as unknown as TransferPlan['items']
  const composedPlan = { ...structuredClone(plan), items } as TransferPlan
  const status = header.status as ExecutionStatus
  const composed = {
    version: CHECKPOINT_VERSION,
    jobId: id,
    plan: composedPlan,
    progress: progressFor(composedPlan),
    status,
    lastCompletedIndex: composedPlan.items.reduce(
      (last, item, index) =>
        item.outcome?.kind === OUTCOME.committed ? index : last,
      -1
    ),
    savedAt: header.savedAt
  }
  try {
    return parseTransferCheckpoint(composed, id)
  } catch (error) {
    throw unreadable(
      `Invalid saved import: ${messageOf(error, 'unreadable record')}`
    )
  }
}

export async function removeStoredCheckpoint(
  storage: Storage,
  id: string,
  // The keys the caller already listed, in the same storage's own namespace. A sweep
  // removing many records then reads the store once instead of once per record.
  keys?: readonly string[]
): Promise<void> {
  // The file list goes first, then the item records, and the header last. Stopping
  // part way then leaves a record that refuses to load rather than one whose
  // remaining items compose as unstarted work, and the removal can run again.
  const prefix = itemPrefix(id)
  await storage.removeItem(planKey(id))
  for (const key of keys ?? (await storage.getKeys()))
    if (key.startsWith(prefix)) await storage.removeItem(key)
  await storage.removeItem(headerKey(id))
}
