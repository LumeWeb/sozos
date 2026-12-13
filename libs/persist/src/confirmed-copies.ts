import { getLogger } from '@logtape/logtape'
import type { Storage } from 'unstorage'
import { messageOf } from '@sozos/contracts'
import {
  sameBinding,
  validBinding,
  type EndpointBinding
} from '@sozos/contracts'

/**
 * One file whose write this browser saw the destination confirm, as the file was
 * reviewed.
 *
 * This is what survives a finished import: enough to answer whether the copy at that
 * path is the one this app made or an older one. Receipts, object ids and a per-file
 * journal are not kept.
 */
export interface ConfirmedCopy {
  fileId: string
  path: string
  size: number
  modifiedTime: number | null
  revision: string | null
  converted: boolean
  /** When this browser last recorded a confirmed write of this file. */
  confirmedAt: number
}

export interface ConfirmedCopies {
  version: 1
  source: EndpointBinding
  destination: EndpointBinding
  copies: ConfirmedCopy[]
}

/**
 * Holds several complete incremental checks before the oldest is dropped.
 *
 * The bound is a size for this store, not a statement about what an import may hold:
 * a copy older than the last few checks is one the destination can still be asked
 * about, and asking is cheaper than a larger store.
 */
const MAX_COPIES = 20_000
const PREFIX = 'confirmed:'
const FIELDS = [
  'adapter',
  'deployment',
  'principal',
  'namespace',
  'root',
  'applicationId',
  'credentialPublicId'
] as const
const COPY_KEYS = [
  'fileId',
  'path',
  'size',
  'modifiedTime',
  'revision',
  'converted',
  'confirmedAt'
]

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function exact(value: unknown, allowed: readonly string[]): boolean {
  return (
    record(value) && Object.keys(value).every((key) => allowed.includes(key))
  )
}

const log = getLogger(['sozos', 'persist'])

/** Stored bindings carry exactly the public observations the comparison uses. */
function normalise(binding: EndpointBinding): EndpointBinding {
  const out: Record<string, string> = {}
  for (const field of FIELDS) {
    const value = binding[field]
    if (value !== undefined) out[field] = value
  }
  return out as unknown as EndpointBinding
}

function identity(binding: EndpointBinding): (string | null)[] {
  return FIELDS.map((field) => binding[field] ?? null)
}

/**
 * One record per account pair, under a key the pair decides.
 *
 * Nothing lists the ledgers. The file check knows which two accounts it compares,
 * and a key derived from that pair cannot be duplicated or split by an interrupted
 * write.
 */
export function confirmedCopiesKey(
  source: EndpointBinding,
  destination: EndpointBinding
): string {
  return (
    PREFIX +
    encodeURIComponent(
      JSON.stringify([identity(source), identity(destination)])
    )
  )
}

export function parseConfirmedCopies(input: unknown): ConfirmedCopies {
  if (
    !exact(input, ['version', 'source', 'destination', 'copies']) ||
    !record(input) ||
    input.version !== 1 ||
    !validBinding(input.source) ||
    !validBinding(input.destination) ||
    !Array.isArray(input.copies) ||
    !input.copies.every(
      (copy) =>
        exact(copy, COPY_KEYS) &&
        record(copy) &&
        typeof copy.fileId === 'string' &&
        copy.fileId !== '' &&
        typeof copy.path === 'string' &&
        copy.path !== '' &&
        typeof copy.size === 'number' &&
        Number.isSafeInteger(copy.size) &&
        copy.size >= 0 &&
        (copy.modifiedTime === null ||
          (typeof copy.modifiedTime === 'number' &&
            Number.isFinite(copy.modifiedTime))) &&
        (copy.revision === null || typeof copy.revision === 'string') &&
        typeof copy.converted === 'boolean' &&
        typeof copy.confirmedAt === 'number' &&
        Number.isFinite(copy.confirmedAt)
    )
  )
    throw new Error('Invalid confirmed-copy record')
  return structuredClone(input) as unknown as ConfirmedCopies
}

/**
 * The history for one account pair, keyed by the source file id it was reviewed
 * from.
 *
 * An unreadable ledger counts as no history; the check still runs. The ledger can
 * only refine a statement the check already makes: "this may have changed since an
 * earlier import" becomes "this has not changed". Losing it costs precision, and a
 * corrupt hint does not stop a scan.
 */
export async function confirmedCopyHistory(
  storage: Storage,
  source: EndpointBinding,
  destination: EndpointBinding
): Promise<Map<string, ConfirmedCopy>> {
  const stored: unknown = await storage.getItem(
    confirmedCopiesKey(source, destination)
  )
  const history = new Map<string, ConfirmedCopy>()
  if (!stored) return history
  let parsed: ConfirmedCopies
  try {
    parsed = parseConfirmedCopies(stored)
  } catch (error) {
    // Answering "no history" and answering "no record" are the same answer to the
    // caller and not to a person: the first means this app never confirmed a copy,
    // the second means it did and the record no longer reads.
    log.warning('a stored {records} record could not be read: {message}', {
      records: 'confirmed copies',
      message: messageOf(error)
    })
    return history
  }
  if (
    !sameBinding(parsed.source, source) ||
    !sameBinding(parsed.destination, destination)
  )
    return history
  for (const copy of parsed.copies) {
    const prior = history.get(copy.fileId)
    if (!prior || prior.confirmedAt <= copy.confirmedAt)
      history.set(copy.fileId, copy)
  }
  return history
}

export interface ConfirmedCopiesWrite {
  source: EndpointBinding
  destination: EndpointBinding
  copies: readonly ConfirmedCopy[]
}

/**
 * Merge new confirmations into the pair's ledger, newest win per file.
 *
 * One writer per account pair. The merge is a read-modify-write on one key, so a
 * second writer that reads the same snapshot drops the first's entry. The caller
 * that holds the job lease is what serializes it.
 */
export async function recordConfirmedCopies(
  storage: Storage,
  write: ConfirmedCopiesWrite
): Promise<void> {
  const source = normalise(write.source)
  const destination = normalise(write.destination)
  const merged = await confirmedCopyHistory(storage, source, destination)
  for (const copy of write.copies) {
    const prior = merged.get(copy.fileId)
    if (!prior || prior.confirmedAt <= copy.confirmedAt)
      merged.set(copy.fileId, copy)
  }
  const copies = [...merged.values()]
    .sort((left, right) => right.confirmedAt - left.confirmedAt)
    .slice(0, MAX_COPIES)
  const value: ConfirmedCopies = { version: 1, source, destination, copies }
  // A writer validates the record it produces; readers validate the envelope.
  parseConfirmedCopies(value)
  await storage.setItem(confirmedCopiesKey(source, destination), value)
}
