import type { FileResource, FolderResource } from '@sozos/contracts'

/**
 * What a folder's box says about the files inside it.
 *
 * The box summarises the rows under it, from what the walk already found there.
 * Without that record it could answer only "nothing" or "everything", and after
 * one file inside is unpicked both answers are wrong, in different ways.
 */
export enum FolderSelection {
  All = 'all',
  Some = 'some',
  None = 'none'
}

/** Every file path under every folder that contains it. */
export function pathsByFolder(
  files: readonly FileResource[]
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>()
  for (const file of files) {
    let boundary = file.path.lastIndexOf('/')
    while (boundary > 0) {
      const folder = file.path.slice(0, boundary)
      const paths = result.get(folder) ?? new Set<string>()
      paths.add(file.path)
      result.set(folder, paths)
      boundary = folder.lastIndexOf('/')
    }
  }
  return result
}

export function folderSelection(
  folder: FolderResource,
  knownPaths: Map<string, Set<string>>,
  selectedPaths: Set<string>
): FolderSelection {
  const known = knownPaths.get(folder.path)
  if (!known?.size) {
    const some = [...selectedPaths].some((path) =>
      path.startsWith(`${folder.path}/`)
    )
    return some ? FolderSelection.Some : FolderSelection.None
  }
  const picked = [...known].filter((path) => selectedPaths.has(path)).length
  if (picked === 0) return FolderSelection.None
  return picked === known.size ? FolderSelection.All : FolderSelection.Some
}
