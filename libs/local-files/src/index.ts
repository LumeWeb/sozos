import { getLogger } from '@logtape/logtape'
import type {
  AuthSession,
  ByteSize,
  EndpointBinding,
  FileResource,
  ProviderCapabilities,
  ReadFileExpectation,
  ResourceEntry
} from '@sozos/contracts'
import { reviewedChildPath } from '@sozos/contracts'
import {
  SignInKind,
  type CloudProvider,
  type CloudProviderPlugin,
  type PickRequest
} from '@sozos/cloud'
import { addFile, addFolder, emptyTree, type LocalTree } from './tree'
import {
  foldersOf,
  pickedPath,
  walk,
  type EntryLike,
  type PickedFile
} from './walk'

const log = getLogger(['sozos', 'local'])

/** The name this drive is registered under, and the only name it answers to. */
export const LOCAL_FILES_NAME = 'local-files'

/**
 * The root every local path hangs off.
 *
 * A pick of several folders still has one root, so a reviewed path names the folder
 * inside the pick rather than the pick itself: dropping `Photos` and `Music` gives
 * `/Photos/…` and `/Music/…`. The name is fixed rather than derived from what was
 * picked, because a path a saved import matched must not change when the same
 * folder is picked again.
 */
export const LOCAL_ROOT = 'this-computer'

/** What the plugin would need to know to say where it connects. */
export function pickDeclaration(): PickRequest {
  return {
    targets: 'both',
    multiple: true,
    label: 'Choose files or a folder',
    description:
      'The files stay on this computer until they are copied. Nothing is uploaded by picking.'
  }
}

/**
 * A selection that cannot be restored, stated as a session.
 *
 * The app keeps a drive token between reloads; this drive has none, and says so with
 * nothing to renew. The value exists only so the provider satisfies the session
 * interface the app calls through.
 */
function selectionSession(): AuthSession {
  return { accessToken: '', expiresAt: Number.POSITIVE_INFINITY, scopes: [] }
}

/**
 * Files and folders on the machine this page runs on.
 *
 * The tree is built once, when the person picks, and every later read is served
 * from it: a listing, a size and a stream all come from the `File` objects the
 * browser handed over, so nothing touches the disk again and a file that vanished
 * afterwards fails on read rather than on review.
 */
export class LocalFilesReader implements CloudProvider {
  readonly name = LOCAL_FILES_NAME
  readonly capabilities: ProviderCapabilities = { supportsRangeRequests: true }
  readonly #tree: LocalTree

  constructor(tree: LocalTree) {
    this.#tree = tree
  }

  async describe(root: string): Promise<EndpointBinding> {
    return {
      adapter: LOCAL_FILES_NAME,
      deployment: 'this-computer',
      principal: 'local',
      namespace: 'local',
      root
    }
  }

  async authenticate(): Promise<AuthSession> {
    return selectionSession()
  }

  async refreshAuth(): Promise<AuthSession> {
    return selectionSession()
  }

  /**
   * The contents of one folder, in path order.
   *
   * Path order rather than pick order, because a resumed run regroups what it has
   * left and the grouping reads the review's order.
   */
  async *listFolder(
    folderId: string,
    relativeDirectory = folderId === '/' ? '' : folderId.replace(/^\//, '')
  ): AsyncIterable<ResourceEntry> {
    const children = [...this.#tree.files.keys(), ...this.#tree.folders]
      .filter((path) => path !== '/')
      .filter((path) => parentOf(path) === (folderId === '/' ? '/' : folderId))
      .sort()
    for (const path of children) {
      const name = path.slice(path.lastIndexOf('/') + 1)
      const reviewed = reviewedChildPath(relativeDirectory, name)
      const file = this.#tree.files.get(path)
      if (file) yield this.#file(path, reviewed, file)
      else
        yield {
          id: path,
          name,
          path: reviewed,
          parentId: folderId
        }
    }
  }

  async getMetadata(
    id: string,
    _relativeDirectory?: string,
    _selectedRoot?: string
  ): Promise<FileResource> {
    const file = this.#tree.files.get(id)
    if (!file) throw new Error(`No file was picked for ${id}`)
    return this.#file(id, id, file)
  }

  async readFile(
    id: string,
    range?: { start: number; end: number },
    signal?: AbortSignal,
    expected?: ReadFileExpectation
  ): Promise<ReadableStream<Uint8Array>> {
    const file = this.#tree.files.get(id)
    if (!file) throw new Error(`No file was picked for ${id}`)
    if (
      expected?.revision !== undefined &&
      expected.revision !== revisionOf(file)
    )
      throw new Error(
        'This file changed on this computer since the review. Review it again.'
      )
    signal?.throwIfAborted()
    return range
      ? file.slice(range.start, range.end + 1).stream()
      : file.stream()
  }

  #file(path: string, reviewed: string, file: LocalFileEntry): FileResource {
    const name = path.slice(path.lastIndexOf('/') + 1)
    return {
      id: path,
      name,
      path: reviewed,
      size: file.size as ByteSize,
      modifiedTime: file.lastModified,
      mimeType: file.type === '' ? null : file.type,
      revision: revisionOf(file),
      parentId: parentOf(path)
    }
  }
}

interface LocalFileEntry {
  readonly size: number
  readonly lastModified: number
  readonly type: string
}

/**
 * What a re-read compares.
 *
 * A local file has no checksum of its own, so the size and the modification time are
 * the whole of what the browser reports about its content. A file touched after the
 * review carries a new time and is refused, which is the same evidence a resumed
 * import uses when it decides a row is still the file it reviewed.
 */
function revisionOf(file: LocalFileEntry): string {
  return `${file.size}:${file.lastModified}`
}

function parentOf(path: string): string {
  const cut = path.lastIndexOf('/')
  return cut <= 0 ? '/' : path.slice(0, cut)
}

/** The folders a picked file list implies, without the root itself. */
export function treeOfPicked(files: readonly PickedFile[]): LocalTree {
  const tree = emptyTree()
  for (const file of files) {
    addFile(tree, pickedPath(file), file)
  }
  for (const folder of foldersOf(
    [...tree.files.keys()].map((path) => ({ path }))
  ))
    addFolder(tree, folder)
  return tree
}

/** Walks a drop into the same shape. */
export async function treeOfEntries(
  roots: readonly EntryLike[]
): Promise<LocalTree> {
  const tree = emptyTree()
  const walked = await walk(roots, (path, file) =>
    addFile(tree, path, file as PickedFile)
  )
  for (const folder of walked.folders) addFolder(tree, folder)
  if (walked.skipped.length > 0)
    log.warn('left {count} folders out of the pick: {paths}', {
      count: walked.skipped.length,
      paths: walked.skipped.map((entry) => entry.path)
    })
  return tree
}

export const localFilesPlugin: CloudProviderPlugin = {
  name: LOCAL_FILES_NAME,
  label: 'This computer',
  // Nothing is stored between reloads: what this drive connects to belongs to the
  // tab that picked it, so asking again is the only way back in.
  ephemeral: true,
  signIn: () => ({ kind: SignInKind.Pick, pick: pickDeclaration() }),
  create: (config) => {
    const tree = config?.tree
    if (!isLocalTree(tree))
      throw new Error('This drive starts from a pick, and nothing was picked.')
    return new LocalFilesReader(tree)
  }
}

function isLocalTree(value: unknown): value is LocalTree {
  if (!value || typeof value !== 'object') return false
  const tree = value as Partial<LocalTree>
  return tree.files instanceof Map && tree.folders instanceof Set
}
