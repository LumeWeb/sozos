import {
  ExecutionStatus,
  ItemState,
  PlanMechanism,
  Placement,
  SelectionKind,
  type ByteSize,
  type ByteTransferPlan,
  type ReferenceTransferPlan,
  type TransferCheckpoint
} from '@sozos/contracts'

/**
 * A reviewed plan as the app builds it, and the checkpoint a run leaves.
 *
 * Kept beside the tests. A fixture in the public entry is one the app can call in
 * production.
 */
export function plan(
  overrides: Partial<ByteTransferPlan> = {}
): ByteTransferPlan {
  const source = {
    adapter: 'reader',
    deployment: 'https://example.invalid',
    principal: 'account',
    namespace: 'files',
    root: 'root'
  }
  return {
    id: 'job',
    mechanism: PlanMechanism.Bytes,
    placement: Placement.PreservePath,
    source,
    destination: { ...source, adapter: 'writer' },
    createdAt: 1,
    updatedAt: 1,
    itemCount: 1,
    totalSize: 5,
    items: [
      {
        id: 'item',
        state: ItemState.Pending,
        retryCount: 0,
        selection: {
          kind: SelectionKind.File,
          file: {
            id: 'file',
            name: 'a',
            path: '/Folder/a',
            parentId: 'folder',
            size: 5 as ByteSize,
            mimeType: 'text/plain',
            modifiedTime: 1,
            checksums: [{ algorithm: 'md5', value: 'Raw', encoding: 'opaque' }]
          }
        }
      }
    ],
    ...overrides
  }
}

export function checkpoint(
  overrides: Partial<Omit<TransferCheckpoint, 'plan'>> & {
    plan?: ByteTransferPlan
  } = {}
): Omit<TransferCheckpoint, 'plan'> & { plan: ByteTransferPlan } {
  return {
    version: 0,
    jobId: 'job',
    status: ExecutionStatus.Ready,
    savedAt: 1,
    lastCompletedIndex: -1,
    plan: plan(),
    progress: {
      completedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      pendingCount: 1,
      unknownCount: 0,
      bytesTransferred: 0,
      totalBytes: 5,
      transferRate: 0
    },
    ...overrides
  }
}

/** The other record this build writes: objects pointed at, not bytes sent. */
export function referencePlan(
  overrides: Partial<ReferenceTransferPlan> = {}
): ReferenceTransferPlan {
  const base = plan()
  return {
    id: 'job',
    mechanism: PlanMechanism.Reference,
    source: base.source,
    destination: base.destination,
    createdAt: 1,
    updatedAt: 1,
    itemCount: 1,
    totalSize: 5,
    items: [
      {
        id: 'item',
        state: ItemState.Pending,
        retryCount: 0,
        selection: {
          kind: SelectionKind.Object,
          object: { objectId: 'object', size: 5, metadata: [1, 2] },
          policy: {
            metadata: { kind: 'preserve' },
            conflict: 'allow-native-upsert'
          }
        }
      }
    ],
    ...overrides
  } as ReferenceTransferPlan
}
