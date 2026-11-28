/**
 * Canonical reviewed paths: one leading slash, and `relativeDirectory` without it.
 * Traversal from the selected root supplies the ancestry; provider path labels do
 * not.
 */
export function reviewedChildPath(
  relativeDirectory: string,
  name: string
): string {
  const components =
    relativeDirectory === '' ? [] : relativeDirectory.split('/')
  for (const part of [...components, name]) {
    if (
      !part ||
      part === '.' ||
      part === '..' ||
      part.includes('\\') ||
      part.includes('/') ||
      part.includes('\u0000')
    )
      throw new Error('Unsupported or ambiguous source path component')
  }
  return '/' + [...components, name].join('/')
}

/**
 * Per-listing guard, shared by provider adapters. The tree UI also checks ancestry
 * for cycles. A repeated id or path means the listing describes two things as one,
 * and neither can be reviewed.
 */
export function checkListingChild<T extends { id: string; path: string }>(
  item: T,
  folderId: string,
  ids: Set<string>,
  paths: Set<string>
): T {
  if (item.id === folderId)
    throw new Error('Unsupported cyclic source hierarchy')
  if (ids.has(item.id) || paths.has(item.path))
    throw new Error('Unsupported ambiguous source hierarchy')
  ids.add(item.id)
  paths.add(item.path)
  return item
}

/**
 * Re-inspect ID ancestry before payload work. A folder can be renamed or moved
 * between the review and the write, and a saved path that still looks valid would
 * write to a location no one reviewed.
 */
export async function currentAncestorPath(
  file: { id: string; name: string; parentId: string },
  rootId: string,
  readFolder: (
    id: string
  ) => Promise<{ id: string; name: string; parentId: string }>
): Promise<string> {
  const seen = new Set([file.id])
  const names = [file.name]
  let parentId = file.parentId
  while (parentId !== rootId) {
    if (!parentId || seen.has(parentId))
      throw new Error('Source ancestry is cyclic or outside the reviewed root')
    seen.add(parentId)
    // Each read names the next parent, so these run in sequence.
    // oxlint-disable-next-line no-await-in-loop
    const folder = await readFolder(parentId)
    if (folder.id !== parentId)
      throw new Error('Source ancestry identity mismatch')
    reviewedChildPath('', folder.name)
    names.unshift(folder.name)
    parentId = folder.parentId
  }
  const name = names.pop()
  if (name === undefined)
    throw new Error('Unsupported or ambiguous source path component')
  return reviewedChildPath(names.join('/'), name)
}
