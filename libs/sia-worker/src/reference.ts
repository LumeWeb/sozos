/** Worker-only ports: native objects stay inside the worker and cross no RPC boundary. */
import {
  messageOf,
  sameBinding,
  validBinding,
  validReference,
  type EndpointBinding,
  type ObjectResource,
  type ReferencePolicy
} from '@sozos/contracts'
import type {
  SiaPackedWriter,
  ReferenceReader,
  ReferenceWriter,
  ReferenceCopyResult
} from '@sozos/contracts'

export interface ReferenceObject {
  id(): string
  size(): number
  metadata(): Uint8Array
  updateMetadata(bytes: Uint8Array): void
  /** Releases the native handle. A handle is freed once, after its last read. */
  free?(): void
}
export interface WorkerSession<Object> extends Partial<SiaPackedWriter> {
  /** A reader must return fresh operation-owned mutable state, never cached/aliased
   * source objects. Capability availability is distinct from transfer role. */
  reference?: Partial<ReferenceReader<Object> & ReferenceWriter<Object>>
}
export function assertReferenceDomain(
  source: EndpointBinding,
  destination: EndpointBinding
) {
  if (
    !validBinding(source) ||
    !validBinding(destination) ||
    source.adapter !== 'sia-storage' ||
    destination.adapter !== 'sia-storage' ||
    source.deployment !== destination.deployment ||
    !source.applicationId ||
    !destination.applicationId ||
    source.namespace !== source.applicationId ||
    destination.namespace !== destination.applicationId ||
    !source.credentialPublicId ||
    !destination.credentialPublicId ||
    source.root !== 'objects' ||
    destination.root !== 'objects' ||
    (source.principal === destination.principal &&
      source.namespace === destination.namespace)
  )
    throw new Error(
      'Unsupported Sia reference domain or source/destination authority overlap'
    )
}
export function describeObject(object: ReferenceObject): ObjectResource {
  return {
    objectId: object.id(),
    size: object.size(),
    metadata: Array.from(object.metadata())
  }
}
export async function referenceBindings<Object>(
  source: WorkerSession<Object>,
  destination: WorkerSession<Object>
) {
  if (
    !source.reference?.resolve ||
    !destination.reference?.pin ||
    !source.describe ||
    !destination.describe
  )
    throw new Error('Sia reference capability unavailable')
  const bindings = {
    source: await source.describe(),
    destination: await destination.describe()
  }
  assertReferenceDomain(bindings.source, bindings.destination)
  return bindings
}
export async function copyReference<Object extends ReferenceObject>(
  source: WorkerSession<Object>,
  destination: WorkerSession<Object>,
  expected: { source: EndpointBinding; destination: EndpointBinding },
  descriptor: ObjectResource,
  policy: ReferencePolicy
): Promise<ReferenceCopyResult> {
  let pinning = false
  let observedObjectId: string | undefined
  let resolved: Object | undefined
  try {
    if (!validReference({ source: descriptor, policy }))
      throw new Error('Unsupported reference policy/descriptor')
    const bindings = await referenceBindings(source, destination)
    if (
      !sameBinding(expected.source, bindings.source) ||
      !sameBinding(expected.destination, bindings.destination)
    )
      throw new Error('Reference endpoint binding changed')
    // Fresh authenticated resolution returns operation-owned state from the live lookup.
    // Installed object()/updateMetadata()/pinObject() ABI; supporting Rust owns the opened Object.
    const object = await source.reference!.resolve!(descriptor.objectId)
    resolved = object
    const current = describeObject(object)
    if (
      current.objectId !== descriptor.objectId ||
      current.size !== descriptor.size ||
      JSON.stringify(current.metadata) !== JSON.stringify(descriptor.metadata)
    )
      throw new Error('Reference source changed since review')
    if (policy.metadata.kind === 'replace')
      object.updateMetadata(Uint8Array.from(policy.metadata.bytes))
    observedObjectId = object.id()
    pinning = true
    await destination.reference!.pin!(object)
    return { success: true, objectId: observedObjectId }
  } catch (error) {
    return {
      success: false,
      effect: pinning ? 'unknown' : 'not-committed',
      error: messageOf(error),
      ...(pinning && observedObjectId ? { observedObjectId } : {}),
      acknowledgedObjectIds: []
    }
  } finally {
    // The pin clones the object on its own side, so the handle this side opened is
    // released once, after the last read of it. A release that fails cannot change what
    // the copy decided: a pin that may have committed stays unknown.
    try {
      resolved?.free?.()
    } catch {
      /* The answer is already decided. */
    }
  }
}
