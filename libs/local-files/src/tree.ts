/**
 * The selection a person pointed at, indexed by the path review will show.
 *
 * The path is the identity of a local file: the browser gives a `File` no id, and
 * a saved import matches its rows by path. Two picks that both resolve to one path
 * therefore describe one row, and the tree is what decides whether they are the
 * same file or a collision.
 */

/** The parts of a `File` this package reads. */
export interface LocalFile {
  readonly name: string
  readonly size: number
  readonly lastModified: number
  readonly type: string
  stream(): ReadableStream<Uint8Array>
  slice(start?: number, end?: number): Blob
}

/** The files and folders one selection holds, keyed by reviewed path. */
export interface LocalTree {
  readonly files: Map<string, LocalFile>
  /** Every folder the walk saw, including the ones that hold nothing. */
  readonly folders: Set<string>
  /** The top-level names, so a pick of several items has one root. */
  readonly roots: Set<string>
}

export function emptyTree(): LocalTree {
  return { files: new Map(), folders: new Set(), roots: new Set() }
}

/** The folder a path sits in. A top-level entry sits in the root. */
export function parentPath(path: string): string {
  const cut = path.lastIndexOf('/')
  return cut <= 0 ? '/' : path.slice(0, cut)
}

/** Adds a folder and every folder above it, because a listing asks for them. */
export function addFolder(tree: LocalTree, path: string): void {
  let current = path
  while (current !== '/' && current !== '') {
    if (tree.folders.has(current)) break
    tree.folders.add(current)
    current = parentPath(current)
  }
  tree.folders.add('/')
}

/**
 * Adds a file, or refuses a second one that only looks like the same file.
 *
 * The same folder dropped twice is a person's slip: the two `File`s carry one size
 * and one modification time, so they are the same bytes read twice and the first is
 * kept. Two different folders that happen to share a name produce different sizes or
 * times, and picking one would write bytes under a path a saved import may already
 * have matched, so the pick is refused and the path is named.
 */
export function addFile(tree: LocalTree, path: string, file: LocalFile): void {
  const held = tree.files.get(path)
  if (held) {
    if (held.size === file.size && held.lastModified === file.lastModified)
      return
    throw new Error(
      `Two different files were picked for ${path}. Pick one of them and try again.`
    )
  }
  tree.files.set(path, file)
  tree.roots.add(path.split('/')[1] ?? '')
  addFolder(tree, parentPath(path))
}

/**
 * The same selection without one top-level entry.
 *
 * A pick is a union of what somebody pointed at, so undoing one of those is
 * subtracting its paths rather than un-picking everything. The entry's own folder is
 * kept while anything else in it remains, and the folders above it stay, because the
 * root every listing starts from is one of them.
 */
export function removeRoot(tree: LocalTree, root: string): LocalTree {
  const under = `/${root}`
  const files = new Map(
    [...tree.files].filter(([path]) => !isUnder(path, under))
  )
  const folders = new Set(
    [...tree.folders].filter((path) => !isUnder(path, under))
  )
  const roots = new Set([...tree.roots].filter((name) => name !== root))
  return { files, folders, roots }
}

function isUnder(path: string, under: string): boolean {
  return path === under || path.startsWith(`${under}/`)
}
