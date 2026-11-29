import {
  PlanMechanism,
  reviewedChildPath,
  type FileResource,
  type TransferPlan
} from '@sozos/contracts'
export function assertReviewedFiles(files: readonly FileResource[]) {
  const paths = new Set<string>()
  for (const file of files) {
    const directory = file.path.slice(1, file.path.lastIndexOf('/'))
    if (
      file.path !== reviewedChildPath(directory, file.name) ||
      paths.has(file.path)
    )
      throw new Error('Unsupported or ambiguous reviewed source path')
    if (!Number.isSafeInteger(file.size) || file.size < 0)
      throw new Error('Invalid reviewed source size')
    if (
      file.modifiedTime === null &&
      !file.revision &&
      !file.hash &&
      !file.checksums?.length
    )
      throw new Error(
        'This file has no original date or other reliable change information. Sozos can’t safely use this review.'
      )
    paths.add(file.path)
  }
}
function normalized(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalized)
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, normalized(v)])
    )
  return value
}
/**
 * Whether two records describe the same reviewed file.
 *
 * Everything a source reported must match, with one exception: a converted file's
 * `size` comes from review, not from the person. The file they picked holds the
 * source's bound and the reviewed plan holds the measured length, so comparing those
 * two numbers reports an untouched selection as changed on every import.
 */
function sameChecksums(left: FileResource, right: FileResource): boolean {
  const one = (file: FileResource) => file.checksums ?? []
  const a = one(left),
    b = one(right)
  // A checksum is the only change signal some sources give, so the three fields that
  // make it a value are compared: an algorithm's output is not the same bytes in
  // another encoding.
  return (
    a.length === b.length &&
    a.every(
      (checksum, index) =>
        checksum.algorithm === b[index]!.algorithm &&
        checksum.value === b[index]!.value &&
        checksum.encoding === b[index]!.encoding
    )
  )
}
export function sameReviewedFile(
  left: FileResource,
  right: FileResource
): boolean {
  const size = (file: FileResource) => (file.converted ? undefined : file.size)
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.path === right.path &&
    left.parentId === right.parentId &&
    size(left) === size(right) &&
    left.modifiedTime === right.modifiedTime &&
    left.mimeType === right.mimeType &&
    left.revision === right.revision &&
    left.hash === right.hash &&
    sameChecksums(left, right) &&
    left.converted?.from === right.converted?.from
  )
}
export function sameReviewedFiles(
  left: readonly FileResource[],
  right: readonly FileResource[]
): boolean {
  return (
    left.length === right.length &&
    left.every((file, index) => sameReviewedFile(file, right[index]!))
  )
}
/** Only reviewed fields. Execution state and effects do not come from caller input. */
export function reviewedIntent(plan: TransferPlan): string {
  return JSON.stringify(
    normalized({
      id: plan.id,
      source: plan.source,
      destination: plan.destination,
      mechanism: plan.mechanism,
      placement:
        plan.mechanism === PlanMechanism.Bytes ? plan.placement : undefined,
      itemCount: plan.itemCount,
      totalSize: plan.totalSize,
      createdAt: plan.createdAt,
      updatedAt: plan.updatedAt,
      items: plan.items.map((i) => ({ id: i.id, selection: i.selection }))
    })
  )
}
