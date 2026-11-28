import type { EndpointBinding } from './endpoints'

/**
 * An object the destination already stores, named well enough to pin it again.
 *
 * Sia copies it by reference: the bytes stay where they are and a second name
 * points at them, so nothing is uploaded.
 */
export interface ObjectResource {
  objectId: string
  size: number
  /** The object's own encoded metadata, as the destination stored it. */
  metadata: readonly number[]
}

/**
 * What a reference copy does to the object it points at.
 *
 * `metadata` is kept or replaced. `conflict` allows a native upsert, which pins the
 * object under a new name; the native call has no create-only mode.
 */
export interface ReferencePolicy {
  metadata: { kind: 'preserve' } | { kind: 'replace'; bytes: readonly number[] }
  conflict: 'allow-native-upsert'
}

export type ReferenceCopyResult =
  | { success: true; objectId: string }
  | {
      success: false
      effect: 'not-committed' | 'unknown'
      error: string
      observedObjectId?: string
      acknowledgedObjectIds: string[]
    }

/** A native object the worker holds, kept inside the worker. */
export interface ReferenceReader<Object> {
  resolve(id: string): Promise<Object>
}

export interface ReferenceWriter<Object> {
  pin(object: Object): Promise<void>
}

/**
 * The worker's reference-copy surface as the main thread sees it.
 *
 * Each request carries both bindings, so the worker copies only between the
 * sessions the review recorded.
 */
export interface ReferenceCopyClient {
  describe(): Promise<{ source: EndpointBinding; destination: EndpointBinding }>
  inspect(objectId: string): Promise<ObjectResource>
  copy(
    bindings: { source: EndpointBinding; destination: EndpointBinding },
    source: ObjectResource,
    policy: ReferencePolicy
  ): Promise<ReferenceCopyResult>
}

/** Accepts integers in a byte's range and rejects every other value. */
export function validOpaqueBytes(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.every(
      (byte) =>
        typeof byte === 'number' &&
        Number.isInteger(byte) &&
        byte >= 0 &&
        byte <= 255
    )
  )
}

/**
 * Parses a copy request that arrived over RPC.
 *
 * Input from another thread is untrusted, so each field is checked and unknown
 * fields are rejected. A cast here would accept metadata this destination did not
 * admit.
 */
export function validReference(
  value: unknown
): value is { source: ObjectResource; policy: ReferencePolicy } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const request = value as { source?: ObjectResource; policy?: ReferencePolicy }
  const keys = Object.keys(request)
  if (!keys.every((key) => ['source', 'policy'].includes(key))) return false
  const source = request.source
  if (!source || Object.keys(source).length !== 3) return false
  if (
    !Object.keys(source).every((key) =>
      ['objectId', 'size', 'metadata'].includes(key)
    )
  )
    return false
  if (typeof source.objectId !== 'string' || source.objectId === '')
    return false
  if (!Number.isSafeInteger(source.size) || source.size < 0) return false
  if (!validOpaqueBytes(source.metadata)) return false
  const policy = request.policy
  if (
    !policy ||
    !Object.keys(policy).every((key) => ['conflict', 'metadata'].includes(key))
  )
    return false
  if (policy.conflict !== 'allow-native-upsert') return false
  if (!policy.metadata) return false
  if (policy.metadata.kind === 'preserve')
    return Object.keys(policy.metadata).every((key) => key === 'kind')
  return (
    policy.metadata.kind === 'replace' &&
    Object.keys(policy.metadata).every((key) =>
      ['kind', 'bytes'].includes(key)
    ) &&
    validOpaqueBytes(policy.metadata.bytes)
  )
}
