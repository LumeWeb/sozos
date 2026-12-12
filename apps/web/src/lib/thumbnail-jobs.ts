import {
  messageOf,
  sameBinding,
  type ByteTransferPlan,
  type FileResource,
  type FileReader,
  type FileWriter,
  type GroupedWrite,
  type TransferCheckpoint,
  type TransferItem,
  OUTCOME,
  ItemState,
  SelectionKind,
  PlanMechanism
} from '@sozos/contracts'
import type { CloudProvider } from '@sozos/cloud'
import {
  SIA_OPTIMAL_DATA_BYTES,
  type SiaStorageWriter
} from '@sozos/sia-storage'
import {
  PREVIEW_ROOT_PREFIX,
  perItemPreviewRoot,
  previewRoot,
  previewSizeRoot,
  previewUnavailablePrefix,
  readStoredCheckpoint,
  removeStoredCheckpoint,
  writeStoredCheckpoint
} from '@sozos/persist'
import { TransferCoordinator, browserJobLease } from '@sozos/transfer'
import type { Storage } from 'unstorage'
import {
  generateImageThumbnails,
  PREVIEW_SIZES,
  readBoundedImage,
  type PreviewSize
} from './image-thumbnails'

/** What a preview's last record says became of it. */
export enum PreviewStatus {
  Confirmed = 'confirmed',
  NeedsChecking = 'needs-checking',
  Unavailable = 'unavailable',
  Waiting = 'waiting'
}
/** The widths a preview is made at, named where they are encoded. */
export { PREVIEW_SIZES, type PreviewSize }
export type PreviewStates = Record<
  string,
  Partial<Record<PreviewSize, PreviewStatus>>
>
const prefix = PREVIEW_ROOT_PREFIX

/** Isolate synthetic derivative checkpoints from normal cloud-resume discovery. */
/** The same records under the preview prefix; exported for tests that seed previews. */
export function previewStorage(storage: Storage): Storage {
  return new Proxy(storage, {
    get(target, prop) {
      if (prop === 'getItem')
        return (key: string) => target.getItem(prefix + key)
      if (prop === 'setItem')
        return (key: string, value: Parameters<Storage['setItem']>[1]) =>
          target.setItem(prefix + key, value)
      if (prop === 'hasItem')
        return (key: string) => target.hasItem(prefix + key)
      if (prop === 'removeItem')
        return (key: string) => target.removeItem(prefix + key)
      if (prop === 'getKeys')
        return async (base = '') =>
          (await target.getKeys(prefix + base))
            .filter((key) => key.startsWith(prefix))
            .map((key) => key.slice(prefix.length))
      const value = Reflect.get(target, prop)
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}

/**
 * One intent per import, covering every derivative it needs.
 *
 * A preview is a few kilobytes of PNG that describes a committed original, and
 * a block is 40 MiB whether or not it is full. A preview travels in the same commit as
 * the copy it describes. Two hundred photos otherwise cost four hundred blocks.
 */

async function checkpointFor(storage: Storage, root: string) {
  const matches: TransferCheckpoint[] = []
  /* oxlint-disable no-await-in-loop -- one store read per key, so a store still opening a transaction is not given a burst */
  for (const key of (await storage.getKeys()).filter((entry) =>
    entry.startsWith('transfer:')
  )) {
    const checkpoint = await readStoredCheckpoint(
      storage,
      key.slice('transfer:'.length)
    )
    if (checkpoint?.plan.source.root === root) matches.push(checkpoint)
  }
  /* oxlint-enable no-await-in-loop */
  if (matches.length > 1)
    throw new Error(
      'More than one saved preview was found. Check your Sia app before trying again.'
    )
  return matches[0]
}

/**
 * The preview journal for a root, stored under that root.
 *
 * An earlier build keyed a preview journal by the job id it invented, which no
 * key-based reader can attribute, and a journal can sit under this root's key while
 * describing another record. A journal that names this root is moved to it, and one
 * that names a different root is dropped, so what is left under the key is this
 * record's own record.
 */
async function journalUnderRoot(
  storage: Storage,
  root: string
): Promise<TransferCheckpoint | undefined> {
  const found =
    (await checkpointFor(storage, root)) ??
    (await readStoredCheckpoint(storage, root))
  if (!found) return undefined
  if (found.plan.source.root !== root) {
    await removeStoredCheckpoint(storage, found.plan.id)
    return undefined
  }
  if (found.plan.id === root) return found
  const plan = { ...found.plan, id: root }
  // The old record goes first: an interruption then leaves no journal, which the next
  // run rebuilds, rather than two journals for one root, which no reader can choose
  // between and which blocks the import it belongs to.
  await removeStoredCheckpoint(storage, found.plan.id)
  await writeStoredCheckpoint(storage, {
    plan,
    status: found.status,
    writePlan: true,
    dirty: plan.items.map((_item, index) => index),
    savedAt: found.savedAt
  })
  return { ...found, jobId: root, plan }
}

/** What one preview's last record says it is, in the order the answers settle. */
function previewState(
  row: TransferItem | undefined,
  unavailable: boolean
): PreviewStatus {
  if (row?.outcome?.kind === OUTCOME.committed) return PreviewStatus.Confirmed
  if (
    row?.outcome?.kind === OUTCOME.unknown ||
    row?.state === ItemState.InProgress
  )
    return PreviewStatus.NeedsChecking
  if (row?.outcome?.kind === OUTCOME.knownNotCommitted || unavailable)
    return PreviewStatus.Unavailable
  return PreviewStatus.Waiting
}

export async function readPreviewStates(
  storage: Storage,
  plan: ByteTransferPlan
): Promise<PreviewStates> {
  const separate = previewStorage(storage)
  const result: PreviewStates = {}
  let index: Map<string, TransferCheckpoint> | undefined
  async function previews() {
    if (index) return index
    index = new Map()
    /* oxlint-disable no-await-in-loop -- one store read per key, so a store still opening a transaction is not given a burst */
    for (const key of (await separate.getKeys()).filter((entry) =>
      entry.startsWith('transfer:')
    )) {
      const checkpoint = await readStoredCheckpoint(
        separate,
        key.slice('transfer:'.length)
      )
      if (!checkpoint) continue
      const root = checkpoint.plan.source.root
      // The import-wide commit is `preview:<id>`; older shapes keep the item
      // (and size) as further segments, and both are still read.
      if (
        root !== previewRoot(plan.id) &&
        !root.startsWith(`${previewRoot(plan.id)}:`)
      )
        continue
      if (index.has(root))
        throw new Error(
          'More than one saved preview was found. Check your Sia app before trying again.'
        )
      index.set(root, checkpoint)
    }
    /* oxlint-enable no-await-in-loop */
    return index
  }
  /* oxlint-disable no-await-in-loop -- one original at a time: the bytes are decoded into a cache with a fixed budget */
  for (const item of plan.items) {
    if (
      !item.selection.output ||
      !['image/png', 'image/jpeg'].includes(item.selection.output.type) ||
      item.selection.output.typeBasis !== 'signature' ||
      item.selection.file.size > 20 * 1024 * 1024 ||
      item.outcome?.kind !== OUTCOME.committed
    )
      continue
    result[item.id] = {}
    if (!item.receipt) {
      result[item.id] = {
        64: PreviewStatus.Unavailable,
        512: PreviewStatus.Unavailable
      }
      continue
    }
    const unavailable = await storage.hasItem(
      previewUnavailablePrefix(plan.id) + item.id
    )
    const checkpoint = (await previews()).get(previewRoot(plan.id))
    /* oxlint-disable no-await-in-loop -- the two sizes share one decoded original, so they are encoded in turn */
    for (const size of PREVIEW_SIZES) {
      // Older records still describe that preview, so they are read. The
      // import-wide commit is the shape checked here.
      const row =
        checkpoint?.plan.items.find(
          (candidate) =>
            candidate.selection.kind === SelectionKind.File &&
            candidate.selection.file.id === `${item.id}:${size}`
        ) ??
        (await previews())
          .get(perItemPreviewRoot(plan.id, item.id))
          ?.plan.items.find(
            (candidate) =>
              candidate.selection.kind === SelectionKind.File &&
              candidate.selection.file.id === `${item.id}:${size}`
          ) ??
        (await previews()).get(previewSizeRoot(plan.id, item.id, size))?.plan
          .items[0]
      result[item.id]![size] = previewState(row, unavailable)
    }
    /* oxlint-enable no-await-in-loop */
    /* oxlint-enable no-await-in-loop */
  }
  return result
}

function identityMatches(left: FileResource, right: FileResource): boolean {
  // A converted file's length belongs to the conversion, not to its identity:
  // the plan holds the measured length and a later listing holds a bound.
  const sameSize = left.converted ? !!right.converted : left.size === right.size
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.path === right.path &&
    left.parentId === right.parentId &&
    sameSize &&
    left.modifiedTime === right.modifiedTime &&
    left.mimeType === right.mimeType &&
    left.revision === right.revision &&
    left.hash === right.hash &&
    JSON.stringify(left.checksums ?? []) ===
      JSON.stringify(right.checksums ?? [])
  )
}

async function sha256(bytes: Uint8Array): Promise<`sha256:${string}`> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes))
  )
  return `sha256:${Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')}`
}

async function verifiedBytes(
  plan: ByteTransferPlan,
  file: FileResource,
  receiptHash: string,
  source: CloudProvider
) {
  const binding = await source.describe(plan.source.root)
  if (!sameBinding(binding, plan.source))
    throw new Error('Cloud account changed before preview generation')
  const directory = file.path.slice(1, file.path.lastIndexOf('/'))
  const first = await source.getMetadata(file.id, directory, plan.source.root)
  if (!identityMatches(first, file))
    throw new Error('Cloud file changed before preview generation')
  const bytes = await readBoundedImage(
    await source.readFile(file.id),
    file.size
  )
  const last = await source.getMetadata(file.id, directory, plan.source.root)
  if (!identityMatches(last, file) || (await sha256(bytes)) !== receiptHash)
    throw new Error('Cloud bytes no longer match the committed original')
  return bytes
}

/** No derivative may start before the original is durably committed with a byte hash and metadata ID. */
export async function runImmediateThumbnails(
  storage: Storage,
  plan: ByteTransferPlan,
  source: CloudProvider,
  destination: SiaStorageWriter,
  onChange?: (states: PreviewStates) => void
): Promise<PreviewStates> {
  // Hold the original job through the derivative writes. Forgetting its local record
  // takes the same lock, so it cannot race this inspection.
  return browserJobLease.withExclusive(plan.id, () =>
    runImmediateThumbnailsLocked(storage, plan, source, destination, onChange)
  )
}

interface PlannedPreview {
  itemId: string
  size: PreviewSize
  receipt: { metadataId: string; contentHash: `sha256:${string}` }
  file: FileResource
}

/**
 * Derivatives already generated for this run, up to a byte limit: measuring every preview
 * first is what lets one commit carry them, and re-reading every source to write
 * them would double the download for a few kilobytes of PNG. Past the cap the
 * oldest leave the cache and are generated again on demand, so memory stays flat
 * however many photos the import holds.
 */
const DERIVATIVE_CACHE_BYTES = 64 * 1024 * 1024

async function runImmediateThumbnailsLocked(
  storage: Storage,
  plan: ByteTransferPlan,
  source: CloudProvider,
  destination: SiaStorageWriter,
  onChange?: (states: PreviewStates) => void
): Promise<PreviewStates> {
  const saved = await readStoredCheckpoint(storage, plan.id)
  if (!saved || saved.plan.mechanism !== PlanMechanism.Bytes)
    throw new Error(
      'Can’t make previews from this saved import. Check your files in the Sia app before trying again.'
    )
  const originals = saved.plan
  const currentDestination = await destination.describe()
  if (!sameBinding(currentDestination, originals.destination))
    throw new Error('Destination changed before preview generation')
  const separate = previewStorage(storage)
  const states = await readPreviewStates(storage, originals)
  onChange?.(structuredClone(states))

  // Measure first: one commit needs every derivative's reviewed size up front,
  // and the measured bytes are then dropped so nothing large is held.
  const planned: PlannedPreview[] = []
  const itemById = new Map(originals.items.map((item) => [item.id, item]))
  const cache = new Map<string, Map<PreviewSize, Uint8Array>>()
  let cachedBytes = 0
  const remember = (
    itemId: string,
    generated: Map<PreviewSize, Uint8Array>
  ) => {
    let size = 0
    for (const bytes of generated.values()) size += bytes.byteLength
    cache.set(itemId, generated)
    cachedBytes += size
    for (const [evicted, bytes] of cache) {
      if (cachedBytes <= DERIVATIVE_CACHE_BYTES || evicted === itemId) break
      let freed = 0
      for (const value of bytes.values()) freed += value.byteLength
      cache.delete(evicted)
      cachedBytes -= freed
    }
  }
  /* oxlint-disable no-await-in-loop -- one original at a time: the bytes are decoded into a cache with a fixed budget */
  for (const item of originals.items) {
    const known = states[item.id]
    if (
      !known ||
      !item.receipt ||
      !item.selection.output ||
      item.selection.kind !== SelectionKind.File ||
      item.outcome?.kind !== OUTCOME.committed
    )
      continue
    const waiting = PREVIEW_SIZES.filter((size) => known[size] === 'waiting')
    if (!waiting.length) continue
    try {
      const bytes = await verifiedBytes(
        originals,
        item.selection.file,
        item.receipt.contentHash,
        source
      )
      const generated = await generateImageThumbnails(
        bytes,
        item.selection.output.type
      )
      remember(item.id, generated)
      /* oxlint-disable no-await-in-loop -- the sizes of one original share its decode, so they are written in turn */
      for (const size of waiting) {
        const derivative = generated.get(size)
        if (!derivative) throw new Error('A preview size was not generated')
        planned.push({
          itemId: item.id,
          size,
          receipt: item.receipt,
          file: {
            id: `${item.id}:${size}`,
            path: `/Previews/${item.id}/thumbnail-${size}.png`,
            name: `thumbnail-${size}.png`,
            parentId: item.id,
            size: derivative.byteLength as FileResource['size'],
            mimeType: 'image/png',
            modifiedTime: item.selection.output.updatedAt,
            revision: await sha256(derivative)
          }
        })
      }
    } catch (cause) {
      // One unreadable original must not cost the rest of the import its previews.
      await storage.setItem(previewUnavailablePrefix(originals.id) + item.id, {
        reason: messageOf(cause)
      })
      /* oxlint-enable no-await-in-loop */
      for (const size of waiting)
        states[item.id]![size] = PreviewStatus.Unavailable
      onChange?.(structuredClone(states))
      /* oxlint-enable no-await-in-loop */
    }
  }
  if (!planned.length) return states

  const root = previewRoot(originals.id)
  const byFileId = new Map(planned.map((row) => [row.file.id, row]))
  const files = planned.map((row) => row.file)
  try {
    // The run takes the lease named by the plan id it stores under, which is this root;
    // admission is held under its own name so the two are not the same lock.
    await browserJobLease.withExclusive(previewRoot(root), async () => {
      // Generated when the packer asks, from the measured copy when it is still
      // cached: the download happens once per original, not once per commit.
      const derivativesFor = async (itemId: string) => {
        const cached = cache.get(itemId)
        if (cached) return cached
        const item = itemById.get(itemId)
        if (
          !item ||
          item.selection.kind !== SelectionKind.File ||
          !item.receipt ||
          !item.selection.output
        )
          throw new Error('Preview changed')
        const bytes = await verifiedBytes(
          originals,
          item.selection.file,
          item.receipt.contentHash,
          source
        )
        const generated = await generateImageThumbnails(
          bytes,
          item.selection.output.type
        )
        remember(itemId, generated)
        return generated
      }
      // The coordinator names plan items itself, so an item id is resolved back
      // to its derivative; the file id is the identity the plan used.
      const itemIdToFileId = new Map<string, string>()
      const fileIdOf = (id: string) => itemIdToFileId.get(id) ?? id
      const streamFor = async (fileId: string) => {
        const row = byFileId.get(fileIdOf(fileId))
        if (!row) throw new Error('Preview changed')
        const bytes = (await derivativesFor(row.itemId)).get(row.size)
        if (!bytes) throw new Error('Preview changed')
        return new ReadableStream<Uint8Array>(
          {
            start(controller) {
              controller.enqueue(Uint8Array.from(bytes))
              controller.close()
            }
          },
          { highWaterMark: 0 }
        )
      }
      const reader: FileReader = {
        async describe(requestedRoot) {
          if (requestedRoot !== root)
            throw new Error('Preview source binding changed')
          const current = await source.describe(originals.source.root)
          if (!sameBinding(current, originals.source))
            throw new Error('Cloud account changed')
          return {
            adapter: 'image-thumbnail',
            deployment: originals.source.deployment,
            principal: originals.source.principal,
            namespace: originals.id,
            root
          }
        },
        async getMetadata(id) {
          const row = byFileId.get(fileIdOf(id))
          if (!row) throw new Error('Preview changed')
          return structuredClone(row.file)
        },
        readFile: (id) => streamFor(id)
      }
      const writer: FileWriter = {
        describe: () => destination.describe(),
        writeFile: (path, data, metadata) => {
          const row = planned.find((candidate) => candidate.file.path === path)
          if (!row) throw new Error('Preview changed')
          return destination.writeThumbnail(
            path,
            data,
            metadata,
            row.receipt,
            row.size
          )
        },
        // A destination that groups previews takes them as one commit; the coordinator
        // otherwise writes them one at a time.
        ...(destination.writeThumbnails
          ? {
              writeGroup: async (writes: readonly GroupedWrite[]) => {
                const prepared = writes.map((write) => {
                  const row = byFileId.get(fileIdOf(write.id))
                  if (!row) throw new Error('Preview changed')
                  return {
                    id: write.id,
                    path: write.path,
                    size: write.size,
                    metadata: write.metadata,
                    original: row.receipt,
                    thumbSize: row.size,
                    // Pulled lazily, so the packer holds one derivative at a time.
                    open: () => write.open()
                  }
                })
                const outcomes = await destination.writeThumbnails!(prepared)
                const byId = new Map(
                  outcomes.map((outcome) => [outcome.id, outcome.result])
                )
                return writes.map((write) => ({
                  id: write.id,
                  result: byId.get(write.id) ?? {
                    success: false,
                    path: write.path,
                    error: 'Sia returned no outcome for this preview'
                  }
                }))
              }
            }
          : {})
      }
      const existing = await journalUnderRoot(separate, root)
      if (existing && existing.plan.mechanism !== PlanMechanism.Bytes)
        throw new Error('Invalid preview intent')
      const engine = new TransferCoordinator(separate, browserJobLease, {
        grouping: { maxBytes: SIA_OPTIMAL_DATA_BYTES * 4, maxItems: 1024 }
      })
      const transfer =
        existing?.plan ??
        (await engine.prepareBytes(
          reader,
          writer,
          files,
          root,
          async (file) => ({
            name: file.name,
            type: 'image/png',
            size: file.size,
            directory: file.path.slice(0, file.path.lastIndexOf('/')),
            createdAt: file.modifiedTime!,
            updatedAt: file.modifiedTime!,
            typeBasis: 'reported',
            timeBasis: 'source'
          }),
          undefined,
          // Stored under the root its previews describe, so a journal that will not
          // read still names the import it belongs to.
          root
        ))
      if (transfer.mechanism !== PlanMechanism.Bytes)
        throw new Error('Invalid preview checkpoint')
      for (const row of transfer.items)
        if (row.selection.kind === SelectionKind.File)
          itemIdToFileId.set(row.id, row.selection.file.id)
      // Unknown writes and changed derivative bytes are rejected by the shared coordinator.
      if (
        existing?.plan.items.some(
          (row) =>
            row.outcome?.kind === OUTCOME.unknown ||
            row.state === ItemState.InProgress
        )
      )
        return
      await engine.executeBytes(transfer, reader, writer)
    })
  } catch (cause) {
    const checkpoint = await checkpointFor(separate, root)
    if (
      !checkpoint ||
      checkpoint.plan.items.some((row) => row.state === ItemState.Pending)
    ) {
      const affected = new Set(planned.map((row) => row.itemId))
      /* oxlint-disable no-await-in-loop -- one record per affected preview, so each receipt is written before the next read */
      for (const itemId of affected)
        await storage.setItem(previewUnavailablePrefix(originals.id) + itemId, {
          reason: messageOf(cause)
        })
      /* oxlint-enable no-await-in-loop */
    }
    // An in-progress or unknown attempt keeps its record unmarked.
  }
  const after = await readPreviewStates(storage, originals)
  for (const itemId of Object.keys(states))
    for (const size of PREVIEW_SIZES)
      states[itemId]![size] = after[itemId]?.[size] ?? PreviewStatus.Unavailable
  onChange?.(structuredClone(states))
  return states
}
