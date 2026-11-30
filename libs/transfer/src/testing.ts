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
  reviewedChildPath,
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
  /** Replaces what the one file is called and how big it is. Its folder and its
   * path follow from that, because a stored plan is only readable while the two
   * agree. */
  file?: Partial<Omit<FileResource, 'path' | 'parentId'>>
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

const folder = 'folder-0'
const name = 'file-a.bin'

const file: FileResource = {
  id: 'file-0',
  name,
  path: reviewedChildPath(folder, name),
  parentId: folder,
  size: 3 as ByteSize,
  modifiedTime: 1,
  mimeType: 'application/octet-stream'
}

/** One byte-transfer plan holding one file, in the state a test asks for. */
export function bytePlanFixture(
  options: BytePlanFixture = {}
): ByteTransferPlan {
  const named: FileResource = { ...file, ...options.file }
  const selected: FileResource = {
    ...named,
    path: reviewedChildPath(folder, named.name)
  }
  const id = options.id ?? 'job-0'
  return {
    id,
    mechanism: PlanMechanism.Bytes,
    placement: Placement.PreservePath,
    // The bindings are the fixture's defaults, not the fixture's own: a test that
    // writes one to build a variant would otherwise change what every later plan
    // in the same worker carries.
    source: { ...source },
    destination: { ...destination },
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
