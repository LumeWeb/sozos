import { getLogger } from '@logtape/logtape'
import {
  checkListingChild,
  reviewedChildPath,
  validBinding
} from '@sozos/contracts'
import type {
  AuthSession,
  ByteSize,
  EndpointBinding,
  FileResource,
  FolderResource,
  ProviderCapabilities,
  ReadFileExpectation,
  ResourceEntry
} from '@sozos/contracts'
import {
  logListing,
  logListingEnd,
  SignInFieldKind,
  SignInKind,
  SourceUnavailable,
  unreachable,
  type CloudProvider,
  type CloudProviderPlugin
} from '@sozos/cloud'

const log = getLogger(['sozos', 'cloud', 'koofr'])

const BASE = 'https://app.koofr.net'
type Config = {
  email: string
  appPassword: string
  fetch?: typeof globalThis.fetch
}
type KoofrFile = {
  name?: unknown
  type?: unknown
  size?: unknown
  modified?: unknown
  contentType?: unknown
  hash?: unknown
}

/** The fields this build reads from a Koofr answer, as Koofr sent them. */
function sentByKoofr(entry: KoofrFile): Record<string, unknown> {
  return {
    name: entry.name,
    type: entry.type,
    size: entry.size,
    modified: entry.modified,
    contentType: entry.contentType,
    hash: entry.hash
  }
}

function validate(config: Config): string {
  if (
    !config.email?.trim() ||
    config.email !== config.email.trim() ||
    !/^[^\s/:\\@]+@[^\s/:\\@]+$/.test(config.email)
  )
    throw new Error('Enter your Koofr account email')
  if (!config.appPassword || config.appPassword.length > 8192)
    throw new Error('Enter a Koofr app password')
  const bytes = new TextEncoder().encode(
    `${config.email}:${config.appPassword}`
  )
  return `Basic ${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))}`
}

function pathId(mountId: string, path: string): string {
  return `${mountId}:${path}`
}
function itemPath(id: string, mountId: string): string {
  if (!id.startsWith(`${mountId}:/`))
    throw new Error('Koofr item is outside this account’s primary storage')
  const path = id.slice(mountId.length + 1)
  let checked = ''
  for (const name of path.slice(1).split('/'))
    checked = reviewedChildPath(checked.slice(1), name)
  if (checked !== path) throw new Error('Invalid Koofr item path')
  return path
}
function fileMetadata(
  value: KoofrFile,
  path: string
): Omit<FileResource, 'id' | 'parentId'> {
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (
    value.type !== 'file' ||
    value.name !== name ||
    !Number.isSafeInteger(value.size) ||
    (value.size as number) < 0 ||
    !Number.isSafeInteger(value.modified) ||
    (value.modified as number) <= 0
  )
    throw new Error('Koofr file details are unavailable or changed')
  const hash =
    typeof value.hash === 'string' && value.hash.length <= 256 ? value.hash : ''
  const size = value.size as number
  const modified = value.modified as number
  return {
    path,
    name,
    size: size as ByteSize,
    modifiedTime: modified,
    mimeType:
      typeof value.contentType === 'string' && value.contentType
        ? value.contentType
        : null,
    revision: `${modified}:${size}:${hash}`
  }
}

export class KoofrProvider implements CloudProvider {
  readonly name = 'koofr'
  readonly capabilities: ProviderCapabilities = {
    // The content endpoint has no Range support: a sample is a prefix read.
    supportsRangeRequests: false
  }
  #authorization: string
  #fetch: typeof globalThis.fetch
  #userId: string | null = null
  #mountId: string | null = null
  #session: AuthSession | null = null

  constructor(config: Config) {
    this.#authorization = validate(config)
    this.#fetch = config.fetch ?? globalThis.fetch.bind(globalThis)
  }

  async #request(
    path: string,
    signal?: AbortSignal,
    redirect: 'error' | 'follow' = 'error'
  ): Promise<Response> {
    const headers = { Authorization: this.#authorization }
    try {
      const response = await this.#fetch(`${BASE}${path}`, {
        method: 'GET',
        headers,
        credentials: 'omit',
        // The content endpoint answers with a redirect to the storage host, so that
        // request follows it. The platform drops the credential on a cross-origin
        // hop, and API calls keep refusing redirects rather than being bounced.
        redirect,
        cache: 'no-store',
        ...(signal ? { signal } : {})
      })
      // Every refusal below throws instead of returning, so the caller never sees the
      // response: the body is this call's to close, or its stream holds the connection
      // for every refused listing and every refused file read in a review.
      if (!response.ok) await response.body?.cancel().catch(() => {})
      // A refused credential is about the account, not about the file this request
      // named: telling the review that is what stops it asking again for every file.
      if (response.status === 401)
        throw new SourceUnavailable(401, {
          message: 'Koofr rejected this email or app password'
        })
      // A 403 is this account being refused one path, which copying the rest survives.
      if (response.status === 403)
        throw new Error(
          'Koofr will not let this account read that path. Check its permissions.'
        )
      if (!response.ok)
        throw new Error(`Koofr request failed (${response.status})`)
      return response
    } catch (error) {
      if (unreachable(error)) throw new SourceUnavailable(0, { cause: error })
      throw error
    }
  }
  async #json(path: string, signal?: AbortSignal): Promise<unknown> {
    return (await this.#request(path, signal)).json() as Promise<unknown>
  }
  #connected(): string {
    if (!this.#mountId || !this.#userId || !this.#session)
      throw new Error('Connect Koofr before browsing its files')
    return this.#mountId
  }
  async #identity(
    signal?: AbortSignal
  ): Promise<{ userId: string; mountId: string }> {
    const user = (await this.#json('/api/v2.1/user', signal)) as {
      id?: unknown
      email?: unknown
    }
    const mounts = (await this.#json('/api/v2.1/mounts', signal)) as {
      mounts?: unknown
    }
    if (
      typeof user?.id !== 'string' ||
      !user.id ||
      typeof user.email !== 'string' ||
      !Array.isArray(mounts?.mounts)
    )
      throw new Error('Koofr account identity could not be verified')
    const primary = mounts.mounts.filter(
      (mount: { isPrimary?: unknown }) => mount?.isPrimary === true
    )
    const mount = primary[0] as { id?: unknown; online?: unknown } | undefined
    if (
      primary.length !== 1 ||
      typeof mount?.id !== 'string' ||
      !/^[a-zA-Z0-9_-]+$/.test(mount.id) ||
      mount.online !== true
    ) {
      // The sentence asks for a reconnect, which is not what fixes two primaries or
      // an offline mount. The counts are what tell them apart.
      log.warning(
        'Koofr primary storage is unavailable: {primaries} primaries in {mounts} mounts, online: {online}',
        {
          mounts: mounts.mounts.length,
          primaries: primary.length,
          online: mount?.online === true
        }
      )
      throw new Error('Koofr primary storage is unavailable')
    }
    log.info(
      'Koofr connected to its primary mount: {primary} of {mounts} mounts',
      {
        mounts: mounts.mounts.length,
        primary: mount.id
      }
    )
    return { userId: user.id, mountId: mount.id }
  }
  async authenticate(signal?: AbortSignal): Promise<AuthSession> {
    this.#session = null
    this.#userId = null
    this.#mountId = null
    const identity = await this.#identity(signal)
    if (signal?.aborted) throw new Error('Koofr connection cancelled')
    this.#userId = identity.userId
    this.#mountId = identity.mountId
    // This marker is local. The app password remains only in the provider instance.
    this.#session = {
      accessToken: crypto.randomUUID(),
      expiresAt: Number.MAX_SAFE_INTEGER,
      scopes: []
    }
    return this.#session
  }
  async refreshAuth(): Promise<AuthSession> {
    this.#connected()
    const identity = await this.#identity()
    if (identity.userId !== this.#userId || identity.mountId !== this.#mountId)
      throw new Error(
        'Koofr account or primary storage changed. Reconnect before importing.'
      )
    return this.#session!
  }
  async describe(root: string): Promise<EndpointBinding> {
    if (root !== 'root') throw new Error('Koofr selected root is unsupported')
    await this.refreshAuth()
    const binding = {
      adapter: this.name,
      deployment: BASE,
      principal: this.#userId!,
      namespace: this.#mountId!,
      root: 'root'
    }
    if (!validBinding(binding))
      throw new Error('Koofr account binding is invalid')
    return binding
  }
  async *listFolder(
    folderId: string,
    relativeDirectory = '',
    onUnsupported?: (message: string) => void
  ): AsyncIterable<ResourceEntry> {
    const mountId = this.#connected()
    const path = folderId === 'root' ? '/' : itemPath(folderId, mountId)
    if (relativeDirectory !== (path === '/' ? '' : path.slice(1)))
      throw new Error('Koofr folder path changed')
    const query = new URLSearchParams({ path })
    const payload = (await this.#json(
      `/api/v2.1/mounts/${mountId}/files/list?${query}`
    )) as { files?: unknown }
    if (!Array.isArray(payload?.files))
      throw new Error('Koofr folder listing is unavailable')
    const ids = new Set<string>()
    const paths = new Set<string>()
    let sent = 0
    for (const entry of payload.files as KoofrFile[]) {
      if (typeof entry?.name !== 'string')
        throw new Error('Koofr returned an unnamed file')
      const childPath = reviewedChildPath(relativeDirectory, entry.name)
      if (entry.type !== 'file' && entry.type !== 'dir') {
        onUnsupported?.(`Skipping unsupported Koofr item: ${entry.name}`)
        continue
      }
      const id = pathId(mountId, childPath)
      const common = {
        id,
        name: entry.name,
        path: childPath,
        parentId: folderId
      }
      const item: ResourceEntry =
        entry.type === 'dir'
          ? (common as FolderResource)
          : {
              ...fileMetadata(entry, childPath),
              ...common
            }
      // What Koofr said about the entry, next to what the mapping read from it.
      logListing(log, sentByKoofr(entry), item)
      sent++
      yield checkListingChild(item, folderId, ids, paths)
    }
    // Koofr answers a folder in one payload, so its answer is the only page there is.
    logListingEnd(log, 'koofr', {
      asked: JSON.stringify(path),
      pages: 1,
      answered: (payload.files as KoofrFile[]).length,
      sent
    })
  }
  async getMetadata(
    fileId: string,
    relativeDirectory = '',
    selectedRootId?: string,
    signal?: AbortSignal
  ): Promise<FileResource> {
    const mountId = this.#connected()
    if (selectedRootId !== undefined && selectedRootId !== 'root')
      throw new Error('Koofr selected root is unsupported')
    const path = itemPath(fileId, mountId)
    const parentPath = path.slice(0, path.lastIndexOf('/')) || '/'
    // A caller with only an id cannot supply the directory, and the id already
    // carries the full path, so the comparison only applies when one is given.
    if (
      relativeDirectory &&
      relativeDirectory !== (parentPath === '/' ? '' : parentPath.slice(1))
    )
      throw new Error('Koofr file path changed')
    const query = new URLSearchParams({ path })
    const info = (await this.#json(
      `/api/v2.1/mounts/${mountId}/files/info?${query}`,
      signal
    )) as KoofrFile
    return {
      ...fileMetadata(info, path),
      id: fileId,
      parentId: parentPath === '/' ? 'root' : pathId(mountId, parentPath)
    }
  }
  async readFile(
    fileId: string,
    range?: { start: number; end: number },
    signal?: AbortSignal,
    expected?: ReadFileExpectation
  ): Promise<ReadableStream<Uint8Array>> {
    const mountId = this.#connected()
    if (range) throw new Error('Koofr partial reads are not supported')
    const path = itemPath(fileId, mountId)
    const metadata = await this.getMetadata(fileId, '', 'root', signal)
    if (
      expected?.revision !== undefined &&
      metadata.revision !== expected.revision
    )
      throw new Error(
        'Koofr source file changed. Review it again before importing.'
      )
    const query = new URLSearchParams({ path })
    const response = await this.#request(
      `/content/api/v2.1/mounts/${mountId}/files/get?${query}`,
      signal,
      'follow'
    )
    if (!response.body) throw new Error('Koofr did not return file bytes')
    return response.body
  }
}

export const koofrPlugin: CloudProviderPlugin = {
  name: 'koofr',
  label: 'Koofr',
  signIn: () => ({
    kind: SignInKind.Prompt,
    prompt: {
      title: 'Connect to Koofr',
      description:
        'Use your Koofr email and a new app password from Koofr’s Password settings. Your main account password isn’t needed. Sozos reads files only from your primary Koofr storage.',
      fields: [
        {
          name: 'email',
          label: 'Koofr email',
          kind: SignInFieldKind.Email,
          autoComplete: 'username'
        },
        {
          name: 'appPassword',
          label: 'App password',
          kind: SignInFieldKind.Password,
          autoComplete: 'off'
        }
      ],
      notes: [
        'Your browser sends this app password directly to Koofr. Sozos doesn’t save it. Files are checked again before download, but a change between that check and the download may go unnoticed.'
      ],
      submitLabel: 'Connect to Koofr'
    }
  }),
  create(config?: Record<string, unknown>): CloudProvider {
    if (typeof config?.email !== 'string')
      throw new Error('Koofr account email is required')
    if (typeof config.appPassword !== 'string')
      throw new Error('Koofr app password is required')
    return new KoofrProvider({
      email: config.email,
      appPassword: config.appPassword,
      ...(typeof config.fetch === 'function'
        ? { fetch: config.fetch as typeof globalThis.fetch }
        : {})
    })
  }
}
