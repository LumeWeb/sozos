import { SelectionKind } from '@sozos/contracts'
import {
  SIA_OPTIMAL_DATA_BYTES,
  siaStorageApplication
} from '@sozos/sia-storage'
import {
  freesSpaceOnCommit,
  planWriteGroups,
  replacementsFirst
} from '@sozos/transfer'
import type { FileTransferItem, TransferItem } from '@sozos/contracts'

/**
 * How the reviewed plan is cut into destination commits.
 *
 * One bin is one `uploadPacked` and one `finalize`, so a bin is the unit a rail
 * carries, a failure is reported once, and a row on the status screen is a bin.
 * Packing is a byte question: a bin fills slabs, and the number of files in it is
 * whatever fits. Four slabs is the span that reaches the quota floor on mixed
 * libraries, and the rounding is per bin.
 */
export const BIN_BYTES = SIA_OPTIMAL_DATA_BYTES * 4

/**
 * A cap on files per bin, as a safety valve.
 *
 * A failed bin is one uncertain row for every file in it, and every file in it
 * costs a metadata write and a pin after the commit, so a bin of a hundred
 * thousand 4 KB files would be a slow, blunt receipt. Bytes fill bins; this only
 * stops a pathological folder from becoming one bin.
 */
export const BIN_ITEM_SAFETY = 10_000

export const BIN_LIMITS = { maxBytes: BIN_BYTES, maxItems: BIN_ITEM_SAFETY }

export interface Bin {
  /** Derived from member ids, so the same plan always names the same bin. */
  key: string
  members: FileTransferItem[]
  bytes: number
}

/**
 * Whether a reviewed replacement shares the commit its neighbours fill.
 *
 * The answer belongs to the destination and is declared by it, not read off the
 * writer in hand. A screen draws these bins before a session is open again, and a
 * restored run has a plan and no writer: asking the writer there would put every
 * replaced file in a commit of its own and take the block field off the screen for
 * the length of the session the run itself is about to open.
 *
 * The coordinator asks the same question of the session it is about to use, so a
 * destination that declares a split its session cannot perform is one whose
 * declaration is wrong: `stageReplacement` and `removeReplaced` are installed by the
 * writer from the one session it was given.
 */
export function groupsReplacements(): boolean {
  return siaStorageApplication.commits.groupedReplacements
}

/**
 * An item that may share a commit.
 *
 * Mirrors the coordinator's rule: a plain file copy, plus a reviewed replacement
 * once the destination can split its upload from its delete. Versions and
 * conditional replacements keep their own commit because their contract is more
 * than an upload.
 */
export function shareable(
  item: TransferItem,
  groupedReplacements: boolean
): item is FileTransferItem {
  if (item.selection.kind !== SelectionKind.File) return false
  // A zero-byte or nonsensical size cannot be packed, and the grouping contract
  // refuses it; such a file keeps its own commit.
  const { size } = item.selection.file
  if (size <= 0 || !Number.isSafeInteger(size)) return false
  const action = item.selection.conflict?.action
  if (!action) return true
  // A replacement shares its commit only where the delete can wait for it. Elsewhere
  // the replacement is a commit of its own, and saying otherwise would count it in a
  // bin whose block never carries it.
  return action === 'overwrite-current' && groupedReplacements
}

/**
 * The plan cut into bins, in the order the run writes them, with everything
 * unshareable left alone.
 *
 * Derived on every render: the plan fixes path and size, so the same items
 * always produce the same bins. A resumed run recomputes bins from what is left,
 * which is also what the executor does.
 */
export function binLayout(
  items: readonly TransferItem[],
  groupedReplacements: boolean
): ({ bin: Bin } | { single: TransferItem })[] {
  const shareableItems = items.filter((item) =>
    shareable(item, groupedReplacements)
  )
  const byId = new Map(shareableItems.map((item) => [item.id, item] as const))
  const bins = new Map<string, Bin>()
  const planned = planWriteGroups(
    shareableItems.flatMap((item) =>
      item.selection.kind === SelectionKind.File
        ? [
            {
              id: item.id,
              path: item.selection.file.path,
              size: item.selection.file.size
            }
          ]
        : []
    ),
    BIN_LIMITS
  )
  const placement = new Map<string, string>()
  for (const group of planned) {
    const members = group.items.map((entry) => byId.get(entry.id)!)
    const key = members.map((member) => member.id).join(',')
    for (const member of members) placement.set(member.id, key)
    bins.set(key, { key, members, bytes: group.bytes })
  }
  const rows: ({ bin: Bin } | { single: TransferItem })[] = []
  const emitted = new Set<string>()
  for (const item of items) {
    const key = placement.get(item.id)
    if (!key) {
      rows.push({ single: item })
      continue
    }
    if (emitted.has(key)) continue
    emitted.add(key)
    // A bin of one file still gets its box: the box is where its blocks are
    // drawn, so a file large enough to fill a bin by itself gets the same
    // treatment as the group beside it.
    rows.push({ bin: bins.get(key)! })
  }
  // The run writes the rows that free space first, then the ones that only add, so
  // the screen lists them in that order: a replacement the list shows waiting
  // behind an add would be ahead of it in the run.
  return replacementsFirst(rows, (row) =>
    ('bin' in row ? row.bin.members : [row.single]).some(freesSpaceOnCommit)
  )
}
