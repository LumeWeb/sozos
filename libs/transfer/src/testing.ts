/**
 * A plan for tests, valid enough to be stored and read back.
 *
 * A tested plan normally comes out of the coordinator, which means a test that
 * only needs *a plan* has to drive a preparation first. This builds one directly,
 * with the fields a store or a screen reads, and leaves the parts a test does not
 * care about at the values review would have produced.
 */
import {
  ItemState,
  Placement,
  PlanMechanism,
  SelectionKind,
  type ByteSize,
  type ByteTransferPlan,
  type EndpointBinding,
  type FileResource,
  type FileTransferItem
} from '@sozos/contracts'

export interface BytePlanFixture {
  id?: string
  /** Replaces the one item this plan holds in its default state. */
  item?: Partial<FileTransferItem>
  /** Replaces the one file this plan holds. */
  file?: Partial<FileResource>
  createdAt?: number
}

const source: EndpointBinding = {
  adapter: 'fixture-source',
  deployment: 'https://example.invalid',
  principal: 'synthetic-account',
  namespace: 'drive',
  root: 'root'
}

const destination: EndpointBinding = {
  ...source,
  adapter: 'fixture-destination'
}

const file: FileResource = {
  id: 'file-0',
  name: 'file-a.bin',
  path: '/folder-0/file-a.bin',
  parentId: 'folder-0',
  size: 3 as ByteSize,
  modifiedTime: 1,
  mimeType: 'application/octet-stream'
}

/** One byte-transfer plan holding one file, in the state a test asks for. */
export function bytePlanFixture(
  options: BytePlanFixture = {}
): ByteTransferPlan {
  const selected: FileResource = { ...file, ...options.file }
  const id = options.id ?? 'job-0'
  return {
    id,
    mechanism: PlanMechanism.Bytes,
    placement: Placement.PreservePath,
    source,
    destination,
    itemCount: 1,
    totalSize: selected.size,
    createdAt: options.createdAt ?? 1,
    updatedAt: options.createdAt ?? 1,
    items: [
      {
        id: `${id}-item-0`,
        state: ItemState.Pending,
        retryCount: 0,
        selection: { kind: SelectionKind.File, file: selected },
        ...options.item
      }
    ]
  }
}
