/**
 * The only persisted transfer format: native entities, one shape, one version.
 *
 * Nothing is published yet. A reader that also accepted older shapes would admit
 * records this build cannot check.
 */
import {
  ExecutionStatus,
  ItemState as State,
  OUTCOME,
  PlanMechanism as Mechanism,
  Placement as Place,
  SelectionKind as Select,
  validBinding,
  validOpaqueBytes,
  reviewedChildPath,
  type ByteTransferPlan,
  type FileTransferItem,
  type ReferenceTransferPlan,
  type TransferItem,
  type TransferPlan,
  type TransferCheckpoint,
  isSettledSkip,
  isSourceReadFailure
} from '@sozos/contracts'
import { count, planId, text } from './shape'
const common = [
  'id',
  'state',
  'error',
  'objectId',
  'receipt',
  'retryCount',
  'retryable',
  'acknowledgedObjectIds',
  'attemptId',
  'outcome',
  'selection'
]
const fileKeys = [
  'id',
  'name',
  'path',
  'size',
  'modifiedTime',
  'mimeType',
  'hash',
  'checksums',
  'revision',
  'parentId',
  // A source-produced file says so in its own record, and the record keeps one shape.
  'converted'
]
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
function validOutcome(item: Record<string, unknown>) {
  if (item.outcome === undefined) return true
  if (!record(item.outcome)) return false
  const v = item.outcome
  if (v.kind === OUTCOME.committed) return item.state === State.Completed
  if (v.kind === OUTCOME.unknown)
    return item.state === State.Failed || item.state === State.InProgress
  if (v.kind === OUTCOME.knownNotCommitted)
    return (
      (item.state === State.Failed || item.state === State.Skipped) &&
      text(v.reason) &&
      item.objectId === undefined &&
      (!Array.isArray(item.acknowledgedObjectIds) ||
        item.acknowledgedObjectIds.length === 0)
    )
  return false
}
/** Every record this build reads is the record it writes. */
export const CHECKPOINT_VERSION = 0
/** Every status a record may name. */
const STATUSES = Object.values(ExecutionStatus)
/**
 * The fields both plan shapes share: state, the values the item has been given, and
 * which combinations of them are valid. Identity and de-duplication stay with the
 * caller, which holds the id set.
 */
function validItemCore(item: Record<string, unknown>): boolean {
  if (
    !Object.values(State).includes(item.state as State) ||
    !count(item.retryCount) ||
    (item.retryable !== undefined && typeof item.retryable !== 'boolean') ||
    (item.error !== undefined && typeof item.error !== 'string') ||
    !validOutcome(item)
  )
    return false
  if (item.objectId !== undefined && !text(item.objectId)) return false
  // A receipt belongs to a reviewed replacement that landed, which is the rule the
  // writer applies before it records one.
  if (
    item.receipt !== undefined &&
    (!record(item.selection) ||
      item.selection.kind !== Select.File ||
      !record(item.selection.output) ||
      item.state !== State.Completed ||
      !text(item.objectId) ||
      !record(item.outcome) ||
      item.outcome.kind !== OUTCOME.committed ||
      !exact(item.receipt, ['metadataId', 'contentHash']) ||
      !text(item.receipt.metadataId) ||
      typeof item.receipt.contentHash !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/.test(item.receipt.contentHash))
  )
    return false
  if (item.attemptId !== undefined && !text(item.attemptId)) return false
  if (
    item.acknowledgedObjectIds !== undefined &&
    (!Array.isArray(item.acknowledgedObjectIds) ||
      !item.acknowledgedObjectIds.every(text) ||
      new Set(item.acknowledgedObjectIds).size !==
        item.acknowledgedObjectIds.length)
  )
    return false
  if (
    item.outcome !== undefined &&
    !exact(
      item.outcome,
      record(item.outcome) && item.outcome.kind === OUTCOME.knownNotCommitted
        ? ['kind', 'reason']
        : ['kind']
    )
  )
    return false
  return consistentRun(item)
}

/**
 * Which combinations of run values are valid, whatever the item selects.
 *
 * The writer checks the record it produces and the reader checks the whole item;
 * both read these rules from here, so a save cannot store what a load refuses.
 */
export function consistentRun(item: Record<string, unknown>): boolean {
  const kind = record(item.outcome) ? item.outcome.kind : undefined
  if (
    item.state === State.Pending &&
    (item.attemptId !== undefined ||
      item.outcome !== undefined ||
      item.objectId !== undefined ||
      item.receipt !== undefined ||
      item.acknowledgedObjectIds !== undefined ||
      item.retryable !== undefined ||
      item.retryCount !== 0)
  )
    return false
  if (item.state === State.InProgress && !text(item.attemptId)) return false
  if (
    item.state === State.Completed &&
    (kind !== OUTCOME.committed || item.retryable === true)
  )
    return false
  if (item.state === State.Failed && kind === undefined) return false
  if (kind === OUTCOME.unknown && item.retryable === true) return false
  return true
}
function byteShape(value: unknown): value is ByteTransferPlan {
  if (
    !exact(value, [
      'id',
      'mechanism',
      'source',
      'destination',
      'placement',
      'items',
      'itemCount',
      'totalSize',
      'createdAt',
      'updatedAt'
    ]) ||
    !planId(value.id) ||
    !validBinding(value.source) ||
    !validBinding(value.destination) ||
    // One format, and this build writes one mechanism: a stored plan sends bytes
    // and keeps each file's reviewed path. A reference copy holds objects and has
    // no paths to re-check, so it needs its own record.
    value.mechanism !== Mechanism.Bytes ||
    value.placement !== Place.PreservePath ||
    !Array.isArray(value.items) ||
    !count(value.itemCount) ||
    !count(value.totalSize) ||
    value.items.length !== value.itemCount ||
    typeof value.createdAt !== 'number' ||
    !Number.isFinite(value.createdAt) ||
    typeof value.updatedAt !== 'number' ||
    !Number.isFinite(value.updatedAt)
  )
    return false
  const ids = new Set<string>()
  for (const item of value.items) {
    if (
      !exact(item, common) ||
      !text(item.id) ||
      ids.has(item.id) ||
      !record(item.selection)
    )
      return false
    ids.add(item.id)
    if (!validItemCore(item)) return false
    if (
      !exact(item.selection, ['kind', 'file', 'output', 'conflict']) ||
      !exact(item.selection.file, fileKeys)
    )
      return false
    const file = item.selection.file
    if (
      (file.converted !== undefined &&
        (!exact(file.converted, ['from', 'label']) ||
          !text((file.converted as Record<string, unknown>).from) ||
          !text((file.converted as Record<string, unknown>).label) ||
          // A reviewed conversion records the length it was measured at.
          !count(file.size) ||
          file.size === 0)) ||
      !count(file.size) ||
      (file.modifiedTime !== null &&
        (typeof file.modifiedTime !== 'number' ||
          !Number.isFinite(file.modifiedTime))) ||
      (file.mimeType !== null && typeof file.mimeType !== 'string') ||
      typeof file.parentId !== 'string' ||
      (file.hash !== undefined && typeof file.hash !== 'string') ||
      (file.revision !== undefined && typeof file.revision !== 'string')
    )
      return false
    if (!text(file.id) || !text(file.name) || !text(file.path)) return false
    if (item.selection.conflict !== undefined) {
      const conflict = item.selection.conflict
      if (item.state === State.Skipped || !record(conflict)) return false
      if (conflict.action === 'replace-if-current') {
        if (
          !exact(conflict, ['action', 'observedId', 'expectedToken']) ||
          !text(conflict.observedId) ||
          !text(conflict.expectedToken)
        )
          return false
      } else if (conflict.action === 'overwrite-current') {
        if (
          !exact(conflict, ['action', 'observedId']) ||
          !text(conflict.observedId)
        )
          return false
      } else if (conflict.action === 'add-version') {
        if (
          !exact(conflict, ['action', 'observedIds']) ||
          !Array.isArray(conflict.observedIds) ||
          !conflict.observedIds.length ||
          !conflict.observedIds.every(text) ||
          new Set(conflict.observedIds).size !== conflict.observedIds.length
        )
          return false
      } else return false
    }
    if (item.selection.output !== undefined) {
      const output = item.selection.output
      if (
        !exact(output, [
          'name',
          'type',
          'size',
          'directory',
          'createdAt',
          'updatedAt',
          'typeBasis',
          'timeBasis'
        ]) ||
        output.name !== file.name ||
        output.size !== file.size ||
        output.directory !== file.path.slice(0, file.path.lastIndexOf('/')) ||
        !text(output.type) ||
        !['signature', 'reported', 'extension', 'unknown'].includes(
          output.typeBasis as string
        ) ||
        !['source', 'import-time'].includes(output.timeBasis as string) ||
        (output.typeBasis === 'unknown' &&
          output.type !== 'application/octet-stream') ||
        (output.typeBasis === 'reported' &&
          (!text(file.mimeType) || output.type !== file.mimeType)) ||
        (output.timeBasis === 'source' &&
          (file.modifiedTime === null ||
            output.createdAt !== file.modifiedTime ||
            output.updatedAt !== file.modifiedTime)) ||
        (output.timeBasis === 'import-time' &&
          ((file.modifiedTime !== null && file.modifiedTime > 0) ||
            output.createdAt !== output.updatedAt)) ||
        typeof output.createdAt !== 'number' ||
        !Number.isFinite(output.createdAt) ||
        output.createdAt <= 0 ||
        typeof output.updatedAt !== 'number' ||
        !Number.isFinite(output.updatedAt) ||
        output.updatedAt <= 0
      )
        return false
    }
    if (
      file.checksums !== undefined &&
      (!Array.isArray(file.checksums) ||
        !file.checksums.every(
          (c) =>
            exact(c, ['algorithm', 'value', 'encoding']) &&
            text(c.algorithm) &&
            text(c.value) &&
            ['hex', 'base64', 'opaque'].includes(c.encoding as string)
        ))
    )
      return false
  }
  const items = value.items as FileTransferItem[]
  // The total is what a run will send, so it adds up the files it can read. A file the
  // source would not open stays in the plan as a settled skip and contributes no bytes.
  if (
    items.reduce(
      (total, item) =>
        isSourceReadFailure(item) ? total : total + item.selection.file.size,
      0
    ) !== value.totalSize
  )
    return false
  const paths = new Set<string>()
  for (const item of items) {
    if (!item.selection || item.selection.kind !== Select.File) return false
    const file = item.selection.file
    try {
      const directory = file.path.slice(1, file.path.lastIndexOf('/'))
      if (
        file.path !== reviewedChildPath(directory, file.name) ||
        paths.has(file.path)
      )
        return false
    } catch {
      return false
    }
    paths.add(file.path)
  }
  return true
}
const referenceKeys = [
  'id',
  'mechanism',
  'source',
  'destination',
  'items',
  'itemCount',
  'totalSize',
  'createdAt',
  'updatedAt'
]
const objectKeys = ['objectId', 'size', 'metadata']

/** A selection that points at an object and says what may be done to it. */
function validObjectSelection(selection: unknown): boolean {
  if (!exact(selection, ['kind', 'object', 'policy'])) return false
  if (selection.kind !== Select.Object) return false
  if (!exact(selection.object, objectKeys)) return false
  const object = selection.object
  // An object may be empty; unlike a converted file, nothing here measured a
  // length that zero would contradict.
  if (
    !text(object.objectId) ||
    !count(object.size) ||
    !validOpaqueBytes(object.metadata)
  )
    return false
  if (!exact(selection.policy, ['metadata', 'conflict'])) return false
  const policy = selection.policy
  // The one conflict rule a reference copy has: the destination's own upsert.
  if (policy.conflict !== 'allow-native-upsert') return false
  if (!record(policy.metadata)) return false
  const metadata = policy.metadata
  if (metadata.kind === 'preserve') return exact(metadata, ['kind'])
  if (metadata.kind === 'replace')
    return (
      exact(metadata, ['kind', 'bytes']) && validOpaqueBytes(metadata.bytes)
    )
  return false
}

/**
 * A reference copy gets its own record. It moves no bytes, so every item points at
 * an object it did not write: it has no path to re-check and no size of its own
 * to sum.
 */
function referenceShape(value: unknown): value is ReferenceTransferPlan {
  if (
    !exact(value, referenceKeys) ||
    !planId(value.id) ||
    !validBinding(value.source) ||
    !validBinding(value.destination) ||
    value.mechanism !== Mechanism.Reference ||
    !Array.isArray(value.items) ||
    !count(value.itemCount) ||
    !count(value.totalSize) ||
    value.items.length !== value.itemCount ||
    typeof value.createdAt !== 'number' ||
    !Number.isFinite(value.createdAt) ||
    typeof value.updatedAt !== 'number' ||
    !Number.isFinite(value.updatedAt)
  )
    return false
  const ids = new Set<string>()
  let total = 0
  for (const item of value.items) {
    if (
      !exact(item, common) ||
      !text(item.id) ||
      ids.has(item.id) ||
      !record(item.selection)
    )
      return false
    ids.add(item.id)
    if (!validItemCore(item)) return false
    if (!validObjectSelection(item.selection)) return false
    total += (item.selection.object as { size: number }).size
  }
  return total === value.totalSize
}

/** Two shapes, and `mechanism` is the only thing that says which. */
function shape(value: unknown): value is TransferPlan {
  return byteShape(value) || referenceShape(value)
}

export function parseTransferPlan(input: unknown): TransferPlan {
  const snapshot = structuredClone(input)
  if (!shape(snapshot)) throw new Error('Invalid transfer intent')
  return snapshot
}
export function parseTransferCheckpoint(
  input: unknown,
  id: string
): TransferCheckpoint {
  if (
    !exact(input, [
      'version',
      'jobId',
      'plan',
      'progress',
      'status',
      'lastCompletedIndex',
      'savedAt'
    ]) ||
    input.version !== CHECKPOINT_VERSION ||
    input.jobId !== id ||
    !exact(input.progress, [
      'completedCount',
      'failedCount',
      'skippedCount',
      'bytesTransferred',
      'totalBytes',
      'transferRate',
      'pendingCount',
      'unknownCount'
    ]) ||
    !shape(input.plan) ||
    input.plan.id !== id
  )
    throw new Error('Invalid saved import. Your saved data was not changed.')
  const cp = structuredClone(input) as unknown as TransferCheckpoint
  parseTransferPlan(cp.plan)
  if (
    !Number.isFinite(cp.savedAt) ||
    !Number.isInteger(cp.lastCompletedIndex) ||
    !Number.isFinite(cp.progress.transferRate) ||
    cp.progress.transferRate < 0
  )
    throw new Error('Invalid checkpoint envelope')
  const items: TransferItem[] = cp.plan.items
  const committed = items.filter((i) => i.outcome?.kind === OUTCOME.committed)
  const terminal = items.every(
    (i) =>
      i.outcome?.kind === OUTCOME.committed ||
      i.outcome?.kind === OUTCOME.knownNotCommitted ||
      i.state === State.Skipped
  )
  const unknown = items.some(
    (i) =>
      i.outcome?.kind === OUTCOME.unknown ||
      (i.state === State.InProgress && i.attemptId)
  )
  if (
    !STATUSES.includes(cp.status) ||
    (cp.status === ExecutionStatus.Completed &&
      committed.length !== items.length) ||
    (cp.status === ExecutionStatus.CompletedWithErrors &&
      (!terminal || committed.length === items.length)) ||
    (cp.status === ExecutionStatus.NeedsReconciliation && !unknown) ||
    // A record waiting to run holds untouched files, and the two skips the review
    // itself settled: a collision the person chose and a file the source would not
    // open. Nothing has been attempted for either, so neither needs a resume.
    (cp.status === ExecutionStatus.Ready &&
      items.some(
        (i) =>
          i.state !== State.Pending &&
          !(isSettledSkip(i) && i.receipt === undefined && i.retryCount === 0)
      ))
  )
    throw new Error('Inconsistent transfer status or progress')
  const expected = {
    completedCount: committed.length,
    failedCount: items.filter((i) => i.state === State.Failed).length,
    skippedCount: items.filter((i) => i.state === State.Skipped).length,
    pendingCount: items.filter(
      (i) => i.state === State.Pending || i.state === State.InProgress
    ).length,
    unknownCount: items.filter(
      (i) => i.state === State.Failed && i.outcome?.kind === OUTCOME.unknown
    ).length,
    // A reference copy commits an object it pointed at, not bytes it sent.
    bytesTransferred: committed.reduce(
      (total, item) =>
        total +
        (item.selection.kind === Select.File ? item.selection.file.size : 0),
      0
    ),
    totalBytes: cp.plan.totalSize
  }
  if (
    Object.entries(expected).some(
      ([key, value]) => cp.progress[key as keyof typeof expected] !== value
    ) ||
    cp.lastCompletedIndex !==
      items.reduce(
        (last, i, index) =>
          i.outcome?.kind === OUTCOME.committed ? index : last,
        -1
      )
  )
    throw new Error('Inconsistent transfer checkpoint')
  return cp
}
