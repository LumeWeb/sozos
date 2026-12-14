import type { EndpointBinding } from './endpoints'
import type { FileResource, PlannedFileMetadata } from './resource'
import type { ObjectResource, ReferencePolicy } from './reference'
import type { TransferProgress } from './progress'

/**
 * What happened to one item.
 *
 * A retry may act on `known-not-committed`: the destination reported that the bytes
 * did not land. `unknown` means nobody can tell, so it schedules no retry.
 */
export const OUTCOME = {
  committed: 'committed',
  knownNotCommitted: 'known-not-committed',
  unknown: 'unknown'
} as const

export type ItemOutcome =
  | { kind: typeof OUTCOME.committed }
  | { kind: typeof OUTCOME.knownNotCommitted; reason: string }
  | { kind: typeof OUTCOME.unknown }

/**
 * Why an item did not commit.
 *
 * The engine writes these values, and the review, the saved-import list and a
 * resumed plan compare against them. The set stays open, because a source adapter
 * may report a reason of its own.
 */
export const NOT_COMMITTED = {
  collisionSkipped: 'collision-skipped',
  destinationRejected: 'destination-rejected',
  freshReviewRequired: 'fresh-review-required',
  interrupted: 'interrupted',
  sourceReadFailed: 'source-read-failed'
} as const

/** Where one item is in its own progress. Separate from what the job is doing. */
export enum ItemState {
  Pending = 'pending',
  InProgress = 'in_progress',
  Completed = 'completed',
  Failed = 'failed',
  Skipped = 'skipped'
}

/**
 * What the job as a whole is doing. A record holds one lifecycle value.
 *
 * The screen the person sees, such as browsing or resolving a conflict, comes from
 * the plan and their input. A second lifecycle field on the record would leave a
 * reader unable to tell which one is current.
 */
export enum ExecutionStatus {
  Ready = 'ready',
  Running = 'running',
  Paused = 'paused',
  Interrupted = 'interrupted',
  Completed = 'completed',
  CompletedWithErrors = 'completed-with-errors',
  NeedsReconciliation = 'needs-reconciliation'
}

/** Whether a stored or received value is one of the statuses above. */
export function isExecutionStatus(value: unknown): value is ExecutionStatus {
  return (
    typeof value === 'string' &&
    (Object.values(ExecutionStatus) as readonly string[]).includes(value)
  )
}

/**
 * What a person can say about a path that review found in the destination. The row
 * that offers the answer and the bulk buttons above it compare against these
 * members.
 */
export enum Decision {
  None = 'none',
  Skip = 'skip',
  Replace = 'replace',
  Version = 'version'
}

/** The conflict choice a person made for one path, before anything is written. */
export type ConflictChoice =
  | { action: 'replace-if-current'; observedId: string; expectedToken: string }
  | { action: 'add-version'; observedIds: string[] }
  | { action: 'overwrite-current'; observedId: string }

/**
 * What an item selects. The parser writes the member, and `FileSelection` and
 * `ObjectSelection` take their shape from it.
 */
export enum SelectionKind {
  File = 'file',
  Object = 'object'
}

/** How a plan moves a resource: by sending bytes, or by pointing at stored objects. */
export enum PlanMechanism {
  Bytes = 'bytes',
  Reference = 'reference'
}

/** Where a byte transfer puts each file. A `ReferenceTransferPlan` has no placement. */
export enum Placement {
  PreservePath = 'preserve-path'
}

/** A file to send: the resource, and what review decided about its name and conflict. */
export interface FileSelection {
  kind: SelectionKind.File
  file: FileResource
  /** The metadata frozen at review time; copied from `file` when absent. */
  output?: PlannedFileMetadata
  conflict?: ConflictChoice
}

/** An object to point at: bytes the destination already stores, and the pin policy. */
export interface ObjectSelection {
  kind: SelectionKind.Object
  object: ObjectResource
  policy: ReferencePolicy
}

/**
 * Fields every item has, whatever it selects.
 *
 * State, outcome, receipt and acknowledged object ids mean the same for a file
 * being sent and for an object being pointed at. Each item type adds its
 * selection.
 */
export interface TransferItemBase {
  id: string
  state: ItemState
  retryCount: number
  // `| undefined` throughout: un-skipping a file or choosing another conflict
  // clears these fields, and a cleared field has to be expressible. A record
  // writes the field it cleared; JSON drops it.
  receipt?: DestinationReceipt | undefined
  error?: string | undefined
  objectId?: string | undefined
  retryable?: boolean | undefined
  acknowledgedObjectIds?: string[] | undefined
  /** Set when a write was attempted. An item with an attempt id is not retried automatically. */
  attemptId?: string | undefined
  outcome?: ItemOutcome | undefined
}

export interface FileTransferItem extends TransferItemBase {
  selection: FileSelection
}

export interface ObjectTransferItem extends TransferItemBase {
  selection: ObjectSelection
}

/** Two item shapes. `selection.kind` says which one an item is. */
export type TransferItem = FileTransferItem | ObjectTransferItem

/**
 * Whether this item was skipped because the destination already held its path.
 *
 * The review counts, the conflict decisions and the finish question all need this
 * answer. A collision skip settles the item; a skip for another reason leaves it open.
 */
export function isCollisionSkip(item: TransferItemBase): boolean {
  return (
    item.state === ItemState.Skipped &&
    item.outcome?.kind === OUTCOME.knownNotCommitted &&
    item.outcome.reason === NOT_COMMITTED.collisionSkipped
  )
}
/**
 * Whether the source would not open this file while the review was prepared.
 *
 * The item is skipped, not failed: nothing about it is the destination's problem, and
 * no run will ask the source for it again. Recording it as an item rather than beside
 * the plan is what keeps `items` the selection a person made — the counts, the start
 * check, the finish question and the saved-import list all read one list.
 */
export function isSourceReadFailure(item: TransferItemBase): boolean {
  return (
    item.state === ItemState.Skipped &&
    item.outcome?.kind === OUTCOME.knownNotCommitted &&
    item.outcome.reason === NOT_COMMITTED.sourceReadFailed
  )
}

/**
 * Whether a skip settles the item, whichever reason produced it.
 *
 * A collision the person chose and a file the source would not read are both settled:
 * neither is a decision the review still owes, and a run has nothing to do for either.
 * A skip that also claims an attempt settles nothing — something was tried and its
 * outcome is what the record would have to describe.
 */
export function isSettledSkip(item: TransferItemBase): boolean {
  return !item.attemptId && (isCollisionSkip(item) || isSourceReadFailure(item))
}

/**
 * What a destination confirmed about one write: the metadata identity it assigned
 * and a hash of the bytes it consumed. A provider's checksum of its stored copy is
 * a different value.
 */
export interface DestinationReceipt {
  metadataId: string
  contentHash: `sha256:${string}`
}

interface TransferIdentity {
  id: string
  source: EndpointBinding
  destination: EndpointBinding
  itemCount: number
  totalSize: number
  createdAt: number
  updatedAt: number
}

/**
 * Two plan shapes. `mechanism` says which one a plan is.
 *
 * A byte transfer keeps each file's reviewed path and holds file items. A
 * reference copy sends no bytes and holds object items.
 */
export type ByteTransferPlan = TransferIdentity & {
  mechanism: PlanMechanism.Bytes
  placement: Placement.PreservePath
  items: FileTransferItem[]
}

export type ReferenceTransferPlan = TransferIdentity & {
  mechanism: PlanMechanism.Reference
  items: ObjectTransferItem[]
}

export type TransferPlan = ByteTransferPlan | ReferenceTransferPlan

export interface TransferCheckpoint {
  /** The checkpoint format this build writes and reads. */
  version: 0
  jobId: string
  plan: TransferPlan
  progress: TransferProgress
  status: ExecutionStatus
  lastCompletedIndex: number
  savedAt: number
}

export interface TransferSnapshot {
  plan: TransferPlan
  status: ExecutionStatus
  progress: TransferProgress
  durable: boolean
  warning?: string
}
