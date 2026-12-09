import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
import { afterEach } from 'vitest'
import type { Storage } from 'unstorage'
import { writeStoredCheckpoint } from '@sozos/persist'
import {
  ExecutionStatus,
  ItemState,
  PlanMechanism,
  Placement,
  SelectionKind,
  type ByteSize,
  type ByteTransferPlan,
  type TransferCheckpoint,
  OUTCOME
} from '@sozos/contracts'

/** Records every line this module writes, so a test reads the report a person would. */
export function recording() {
  const logs = createLogRecorder()
  configureSync({
    sinks: { logs: logs.sink },
    loggers: [
      { category: ['logtape', 'meta'], sinks: [] },
      { category: ['sozos', 'persist'], lowestLevel: 'debug', sinks: ['logs'] }
    ]
  })
  return logs
}

afterEach(() => {
  resetSync()
})

/**
 * Persist a fixture in the stored layout.
 *
 * The writer takes the plan, the status and the item indexes that changed, so a
 * fixture must say `dirty`. Otherwise only the header moves and the read-back
 * is composed from a plan the fixture never wrote.
 */
export async function writeFixture(
  storage: Storage,
  record: TransferCheckpoint
) {
  await writeStoredCheckpoint(storage, {
    plan: record.plan,
    status: record.status,
    savedAt: record.savedAt,
    writePlan: true,
    dirty: record.plan.items.map((_, index) => index)
  })
}

type ByteCheckpoint = TransferCheckpoint & { plan: ByteTransferPlan }

export function checkpoint(id: string): ByteCheckpoint {
  const file = {
    id: 'file',
    name: 'file.pdf',
    path: '/file.pdf',
    parentId: 'root',
    size: 10 as ByteSize,
    modifiedTime: 1,
    mimeType: 'application/pdf'
  }
  const binding = {
    adapter: 'dropbox',
    deployment: 'https://fixture.invalid',
    principal: 'owner',
    namespace: 'home',
    root: 'root'
  }
  return {
    version: 0,
    jobId: id,
    status: ExecutionStatus.Completed,
    savedAt: 123,
    lastCompletedIndex: 0,
    plan: {
      id,
      mechanism: PlanMechanism.Bytes,
      placement: Placement.PreservePath,
      source: binding,
      destination: { ...binding, adapter: 'sia-storage' },
      createdAt: 1,
      updatedAt: 1,
      totalSize: 10,
      itemCount: 1,
      items: [
        {
          id: 'item',
          state: ItemState.Completed,
          outcome: { kind: OUTCOME.committed },
          retryCount: 0,
          selection: { kind: SelectionKind.File, file }
        }
      ]
    },
    progress: {
      completedCount: 1,
      failedCount: 0,
      skippedCount: 0,
      pendingCount: 0,
      unknownCount: 0,
      bytesTransferred: 10,
      totalBytes: 10,
      transferRate: 0
    }
  }
}

/** A finished record of the other mechanism: objects pointed at, no bytes sent. */
export function referenceCheckpoint(id: string): TransferCheckpoint {
  const base = checkpoint(id)
  return {
    ...base,
    plan: {
      id,
      mechanism: PlanMechanism.Reference,
      source: base.plan.source,
      destination: base.plan.destination,
      createdAt: 1,
      updatedAt: 1,
      itemCount: 1,
      totalSize: 10,
      items: [
        {
          id: 'item',
          state: ItemState.Completed,
          outcome: { kind: OUTCOME.committed },
          objectId: 'object',
          retryCount: 0,
          selection: {
            kind: SelectionKind.Object,
            object: { objectId: 'object', size: 10, metadata: [] },
            policy: {
              metadata: { kind: 'preserve' },
              conflict: 'allow-native-upsert'
            }
          }
        }
      ]
    }
  } as TransferCheckpoint
}

export function unstarted(id: string): ByteCheckpoint {
  const draft = checkpoint(id)
  draft.status = ExecutionStatus.Paused
  draft.progress.pendingCount = 1
  draft.progress.completedCount = 0
  draft.progress.bytesTransferred = 0
  draft.lastCompletedIndex = -1
  draft.plan.items[0]!.state = ItemState.Pending
  delete draft.plan.items[0]!.outcome
  return draft
}

export function neverStarted(id: string) {
  const item = structuredClone(checkpoint('template').plan.items[0]!)
  item.id = id
  item.state = ItemState.Pending
  item.retryCount = 0
  item.selection.file.id = `source-${id}`
  item.selection.file.name = `${id}.pdf`
  item.selection.file.path = `/${id}.pdf`
  delete item.outcome
  return item
}

export function partlyFinished(id: string): ByteCheckpoint {
  const partial = checkpoint(id)
  const item = partial.plan.items[0]!
  // A finished item keeps the attempt id it recorded before its payload, and its object id.
  item.attemptId = 'recorded-attempt'
  item.objectId = 'committed-object'
  partial.plan.items = [item, neverStarted('item-2'), neverStarted('item-3')]
  partial.plan.itemCount = 3
  partial.plan.totalSize = 30
  partial.status = ExecutionStatus.Paused
  partial.lastCompletedIndex = 0
  partial.progress = {
    ...partial.progress,
    completedCount: 1,
    pendingCount: 2,
    unknownCount: 0,
    bytesTransferred: 10,
    totalBytes: 30
  }
  return partial
}

afterEach(() => {
  resetSync()
})
