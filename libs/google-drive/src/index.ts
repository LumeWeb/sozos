import { getLogger } from '@logtape/logtape'
import { isFolder, messageOf, validBinding } from '@sozos/contracts'
import {
  reviewedChildPath,
  checkListingChild,
  currentAncestorPath
} from '@sozos/contracts'
import { googleIdentityAvailable, loadGoogleIdentity } from './identity'
import type {
  AuthSession,
  ByteSize,
  EndpointBinding,
  FileResource,
  FolderResource,
  ResourceEntry,
  ProviderCapabilities
} from '@sozos/contracts'
import {
  conversionFor,
  workspaceLabel,
  EXPORT_LIMIT_BYTES,
  type WorkspaceConversion
} from './conversion'
import {
  bytesStream,
  ConvertedBytes,
  createAuthenticatedClient,
  drainStream,
  isConverted,
  logListing,
  logListingEnd,
  missingVariable,
  parseCloudTimestamp,
  SIGN_IN_CANCELLED,
  SignInKind,
  untilAborted,
  type CloudProvider,
  type CloudProviderPlugin,
  type KyInstance
} from '@sozos/cloud'

/** A renewal nobody answers, which no window and no Cancel can end. */
const RENEWAL_TIMEOUT_MS = 60_000

/** What a failed renewal says: nothing was cancelled, something must be redone. */
const RENEWAL_FAILED =
  'Google Drive could not renew access. Reconnect Google Drive to continue.'

const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.readonly']
/**
 * Said when a copy needs a token and nobody may be asked for one.
 *
 * It is a per-file answer: the files already sent are still sent, and reconnecting
 * lets the rest continue.
 */
const SESSION_EXPIRED =
  'Your Google Drive sign-in has expired. Reconnect Google Drive, then continue the import.'
const log = getLogger(['sozos', 'cloud', 'google-drive'])

const DRIVE_API = 'https://www.googleapis.com/drive/v3'
const FOLDER_MIME = 'application/vnd.google-apps.folder'

/** What a folder listing asks the drive for: the ask decides what it can answer. */
function rootQuery(folderId: string): string {
  return `'${folderId}' in parents and trashed=false${folderId === 'root' ? " and 'me' in owners" : ''}`
}
const WORKSPACE_MIME_PREFIX = 'application/vnd.google-apps.'

export interface GoogleDriveConfig {
  clientId: string
  fetch?: typeof globalThis.fetch
}

interface DriveFileResource {
  id: string
  name: string
  mimeType: string
  size?: string
  modifiedTime?: string
  md5Checksum?: string
  version?: string
  driveId?: string
  parents?: string[]
  trashed?: boolean
}

/**
 * The fields this build reads from a Drive answer, as Drive sent them.
 *
 * `size` arrives as a string in Drive's JSON and becomes a number in the mapping,
 * so it is printed with the quotes it came with.
 */
function sentByDrive(resource: DriveFileResource): Record<string, unknown> {
  return {
    name: resource.name,
    mimeType: resource.mimeType,
    size: resource.size,
    modifiedTime: resource.modifiedTime,
    md5Checksum: resource.md5Checksum,
    parents: resource.parents,
    trashed: resource.trashed
  }
}

interface DriveListResponse {
  kind?: string
  incompleteSearch?: boolean
  files: DriveFileResource[]
  nextPageToken?: string
}

export class GoogleDriveProvider implements CloudProvider {
  readonly name = 'google-drive'
  readonly capabilities: ProviderCapabilities = {
    supportsRangeRequests: true
  }

  #clientId: string
  /**
   * Whether a lapsed token may open Google's sign-in window.
   *
   * Off while a copy runs: Google Identity Services will happily put an account
   * window on screen from inside a fetch, which interrupts the import and, if the
   * window is left alone, blocks it forever. A transfer that needs a new token
   * fails that file and says so.
   */
  #interactive = true
  #session: AuthSession | null = null
  #client: KyInstance
  #homeRoot: { token: string; id: string } | null = null
  /** Document types seen by id, so a resumed session can convert without relisting. */
  #documents = new Map<string, WorkspaceConversion>()
  /**
   * Measured conversion lengths, and the bytes behind them while they fit.
   *
   * Kept for the session: review records these lengths, and a recheck must not
   * disagree with the plan it is checking. Keeping the bytes means the write that
   * follows reuses the download review already paid for.
   */
  #converted = new ConvertedBytes()

  constructor(config: GoogleDriveConfig) {
    this.#clientId = config.clientId
    this.#client = createAuthenticatedClient({
      provider: 'google-drive',
      fetch: config.fetch,
      getAccessToken: () => this.#session?.accessToken,
      onUnauthorized: async () => {
        const session = await this.refreshAuth()
        return session.accessToken
      }
    })
  }

  restoreSession(session: AuthSession): void {
    this.#session = session
    // A different session may be a different account, so a cached root id from the
    // previous session does not apply.
    this.#homeRoot = null
  }

  /**
   * GIS renews a lapsed token silently while the person's Google session lives,
   * so an expired stored token is still worth handing back on reload.
   *
   * It holds no refresh token and does not survive a Google sign-out; that needs the
   * authorization-code flow and a client secret this bundle does not carry.
   */
  readonly renewsFromCache = true

  /*
   * Why Google's stored session holds an access token and no refresh token.
   *
   * A refresh token comes from the authorization-code exchange with
   * `access_type=offline`, and Google's token endpoint refuses that exchange for
   * a web client without its client secret ("client_secret is missing"). This app
   * ships no secret, so the browser-only alternative is Google Identity Services'
   * token model: the tab holds the access token, and a reload renews it with
   * `prompt: ''` while the person's Google session lives. Surviving a Google
   * sign-out needs a server to hold the secret and the refresh tokens; this build
   * has none.
   */

  allowInteractiveAuth(allowed: boolean): void {
    this.#interactive = allowed
  }

  preparePopupAuth(): void | Promise<void> {
    if (googleIdentityAvailable()) return
    return loadGoogleIdentity()
  }

  async authenticate(signal?: AbortSignal): Promise<AuthSession> {
    // The token client owns the window and offers no way to close it; what this
    // build can do is stop waiting and say what every other drive says.
    const session = await untilAborted(
      this.#requestToken({ prompt: 'consent' }),
      signal
    )
    this.restoreSession(session)
    return session
  }

  async refreshAuth(): Promise<AuthSession> {
    if (!this.#interactive) throw new Error(SESSION_EXPIRED)
    const session = await this.#requestToken({ prompt: '' })
    this.restoreSession(session)
    return session
  }

  async *searchFiles(
    query: string,
    signal?: AbortSignal
  ): AsyncIterable<FileResource> {
    if (!query.trim()) return
    const seen = new Set<string>()
    const paths = new Set<string>()
    const pages = new Set<string>()
    let pageToken: string | undefined
    const escaped = query.trim().replace(/\\/g, '\\\\').replace(/'/g, "\\'")
    // Pages are fetched one at a time: the next request needs the cursor the
    // last one returned.
    do {
      if (signal?.aborted) return
      const params = new URLSearchParams({
        q: `name contains '${escaped}' and 'me' in owners and trashed=false and mimeType != '${FOLDER_MIME}'`,
        fields:
          'files(id,name,mimeType,size,modifiedTime,md5Checksum,version,parents,trashed),nextPageToken,incompleteSearch',
        pageSize: '100',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true'
      })
      if (pageToken) params.set('pageToken', pageToken)
      // oxlint-disable-next-line no-await-in-loop
      const response = await this.#client.get(`${DRIVE_API}/files?${params}`, {
        ...(signal ? { ...(signal ? { signal } : {}) } : {})
      })
      if (!response.ok)
        throw new Error(`Drive search failed: ${response.status}`)
      // oxlint-disable-next-line no-await-in-loop
      const data = (await response.json()) as DriveListResponse
      if (data.incompleteSearch || !Array.isArray(data.files))
        throw new Error('Drive search is incomplete')
      for (const file of data.files) {
        if (signal?.aborted) return
        if (!file.id || seen.has(file.id))
          throw new Error('Duplicate or invalid Drive search result')
        seen.add(file.id)
        let resolved: FileResource
        try {
          // oxlint-disable-next-line no-await-in-loop
          resolved = await this.getMetadata(file.id, '', 'root')
        } catch (cause) {
          // A name that cannot be a destination path leaves the other search results
          // in place. The name is not printed; a result that cannot be imported does
          // not appear.
          if (
            !/not a file or was filtered|Unsupported or ambiguous source path component|in the trash/.test(
              messageOf(cause, '')
            )
          )
            throw cause
          continue
        }
        if (resolved.id !== file.id)
          throw new Error('Drive search identity changed')
        // Two files Drive allows with one name in one folder resolve to one
        // destination path, and a plan would write both there. The listing refuses
        // that, and a search result must not decide it differently.
        if (paths.has(resolved.path))
          throw new Error('Duplicate Drive search result path')
        paths.add(resolved.path)
        if (signal?.aborted) return
        yield resolved
      }
      pageToken = data.nextPageToken
      if (pageToken && pages.has(pageToken))
        throw new Error('Drive search cursor did not advance')
      if (pageToken) pages.add(pageToken)
    } while (pageToken)
  }

  async *listFolder(
    folderId: string,
    relativeDirectory = '',
    onUnsupported?: (message: string) => void
  ): AsyncIterable<ResourceEntry> {
    const ids = new Set<string>()
    const paths = new Set<string>()
    // Converted documents claim names after the walk, so a second converted document
    // with the same name must not read the first one as a stored file.
    const storedPaths = new Set<string>()
    const converted: ResourceEntry[] = []
    const report = (message: string) => onUnsupported?.(message)
    let pageToken: string | undefined
    // The tokens this walk has followed. A server that repeats one would
    // otherwise be an endless listing: the same guard the search walk has.
    const pages = new Set<string>()
    // The query is what a root listing can contain, so the end of the walk names it.
    const asked = rootQuery(folderId)
    let answered = 0
    let sent = 0

    // One page at a time: the next request carries the cursor this page returned.
    do {
      const params = new URLSearchParams({
        q: asked,
        fields:
          'files(id,name,mimeType,size,modifiedTime,md5Checksum,version,parents,trashed),nextPageToken,incompleteSearch',
        pageSize: '100',
        supportsAllDrives: 'true'
      })
      if (pageToken) {
        params.set('pageToken', pageToken)
      }

      // oxlint-disable-next-line no-await-in-loop
      const response = await this.#client.get(
        `${DRIVE_API}/files?${params.toString()}`
      )

      if (!response.ok) {
        // oxlint-disable-next-line no-await-in-loop
        const body = await response.text()
        throw new Error(`Drive list failed: ${response.status} ${body}`)
      }

      // oxlint-disable-next-line no-await-in-loop
      const data = (await response.json()) as DriveListResponse
      if (data.incompleteSearch || !Array.isArray(data.files))
        // A partial page would silently hide files that are in the folder the person
        // selected.
        throw new Error('Drive list is incomplete')

      answered += data.files.length
      const entries: { raw: DriveFileResource; item: ResourceEntry | null }[] =
        []
      for (const file of data.files) {
        try {
          const item = this.#mapResource(file, folderId, relativeDirectory)
          // What Drive said about the entry, next to what the mapping read from it:
          // a name or a length that reaches the screen wrong names its field here.
          if (item) logListing(log, sentByDrive(file), item)
          entries.push({ raw: file, item })
        } catch (cause) {
          // One name Drive allows and a destination path does not must not stop
          // the listing: report it and keep going. A caller that cannot tolerate
          // a partial listing says so by not passing `onUnsupported`, and then the
          // listing fails.
          if (!onUnsupported) {
            // The item is the answer to why a folder would not list, and it is the one
            // thing the failure itself does not carry: a screen that shows nothing
            // names the drive, and the drive names nothing.
            log.warning(
              '{name} could not be named as a destination path: {message}',
              {
                id: file.id,
                name: JSON.stringify(file.name),
                mimeType: file.mimeType,
                message: messageOf(cause)
              }
            )
            throw cause
          }
          // The reason is in the log, in the words of the rule that refused it; the
          // sentence here is what a person reads.
          onUnsupported(
            `${JSON.stringify(file.name)} was skipped: its name cannot be used in a destination path.`
          )
        }
      }
      // A document Drive will not export is worth naming once: without it a folder of
      // forms looks empty.
      for (const { raw } of entries.filter((entry) => !entry.item))
        report(
          `${JSON.stringify(raw.name)} was skipped: Drive does not export ${workspaceLabel(raw.mimeType)} items.`
        )
      // A converted document takes the name Google adds a suffix to. A stored
      // file already at that name is the one visible in Drive, so it claims the
      // name and the conversion is reported.
      for (const { raw, item } of entries) {
        if (!item) continue
        if (folderId === 'root' && item.parentId !== 'root') {
          // oxlint-disable-next-line no-await-in-loop
          const rootId = await this.#myDriveRootId()
          if (raw.parents?.length !== 1 || item.parentId !== rootId)
            throw new Error(
              'Google Drive root listing has an unexpected parent'
            )
          item.parentId = 'root'
        }
        // A converted document is named after the whole walk: Google adds the
        // suffix, and a stored file carrying that name can arrive on any page.
        if (isConverted(item)) {
          converted.push(item)
          continue
        }
        storedPaths.add(item.path)
        sent++
        yield checkListingChild(item, folderId, ids, paths)
      }

      pageToken = data.nextPageToken
      if (pageToken && pages.has(pageToken))
        throw new Error('Drive list cursor did not advance')
      if (pageToken) pages.add(pageToken)
    } while (pageToken)

    // A stored file claims the name it has in Drive; the converted document that
    // would land on it is reported instead of replacing it.
    for (const item of converted) {
      if (storedPaths.has(item.path)) {
        // A caller with no listener gets the collision as an error: a listing that
        // silently drops a document is a listing that lies about the folder.
        const message = `${JSON.stringify(item.name)} was skipped: this folder already has a file with that name, and the converted document would replace it.`
        if (!onUnsupported) throw new Error(message)
        report(message)
        continue
      }
      sent++
      yield checkListingChild(item, folderId, ids, paths)
    }
    logListingEnd(log, 'google-drive', {
      asked,
      pages: pages.size + 1,
      answered,
      sent
    })
  }

  async describe(root: string): Promise<EndpointBinding> {
    const about = await this.#client.get(
      `${DRIVE_API}/about?fields=user(permissionId)`
    )
    if (!about.ok)
      throw new Error(
        'Google Drive couldn’t confirm which account is connected. Reconnect with read-only access.'
      )
    const user = await about.json<{ user?: { permissionId?: string } }>()
    const inspect = async (id: string) => {
      const response = await this.#client.get(
        `${DRIVE_API}/files/${encodeURIComponent(id)}?fields=id,mimeType,driveId&supportsAllDrives=true`
      )
      if (!response.ok)
        throw new Error('Google Drive selected root could not be verified')
      return response.json<DriveFileResource>()
    }
    const home = await inspect('root')
    const selected =
      root === 'root' || root === home.id ? home : await inspect(root)
    if (
      !user.user?.permissionId ||
      !home.id ||
      !selected.id ||
      selected.mimeType !== FOLDER_MIME
    )
      throw new Error(
        'Google Drive authenticated principal or folder evidence is missing'
      )
    const binding = {
      adapter: this.name,
      deployment: DRIVE_API,
      principal: user.user.permissionId,
      namespace: selected.driveId ?? home.id,
      root: root === 'root' ? 'root' : selected.id
    }
    if (!validBinding(binding))
      throw new Error('Google Drive authenticated binding is malformed')
    return binding
  }

  async readFile(
    fileId: string,
    range?: { start: number; end: number },
    signal?: AbortSignal
  ): Promise<ReadableStream<Uint8Array>> {
    const measured = this.#converted.bytes(fileId)
    if (measured) return bytesStream(measured, range)
    const conversion = this.#documents.get(fileId)
    if (conversion)
      return this.#exportDocument(fileId, conversion, signal, range)

    const headers: Record<string, string> = {}
    if (range) {
      headers.Range = `bytes=${range.start}-${range.end}`
    }

    const response = await this.#client.get(
      `${DRIVE_API}/files/${fileId}?alt=media&supportsAllDrives=true`,
      { headers, ...(signal ? { ...(signal ? { signal } : {}) } : {}) }
    )

    if (!response.ok) {
      const body = await response.text()
      // Google says this is a document. The request that failed is the probe:
      // convert it now, so the caller asks once.
      if (response.status === 403 && body.includes('fileNotDownloadable'))
        return this.#exportById(fileId, signal, range)
      throw new Error(`Drive download failed: ${response.status} ${body}`)
    }

    if (!response.body) {
      throw new Error('Drive download failed: no response body')
    }

    return response.body as ReadableStream<Uint8Array>
  }

  /**
   * Exact length of a converted document, producing it now if this session has
   * not measured it yet.
   *
   * Review needs a real length before it can promise the destination anything,
   * and Google only reports one by producing the bytes. Keeping them means the
   * write that follows reuses this download.
   */
  async measureFile(fileId: string, signal?: AbortSignal): Promise<ByteSize> {
    const measured = this.#converted.size(fileId)
    if (measured) return measured as ByteSize
    const conversion =
      this.#documents.get(fileId) ?? (await this.#documentType(fileId, signal))
    if (!conversion)
      throw new Error('Google Drive: this file is not a document to convert')
    // The signal is on the export request itself, so an abandoned measurement
    // fails that stream.
    const bytes = await drainStream(
      await this.#exportDocument(fileId, conversion, signal)
    )
    return this.#converted.remember(fileId, bytes) as ByteSize
  }

  async #exportDocument(
    fileId: string,
    conversion: WorkspaceConversion,
    signal?: AbortSignal,
    range?: { start: number; end: number }
  ): Promise<ReadableStream<Uint8Array>> {
    const response = await this.#client.get(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(conversion.mimeType)}&alt=media`,
      { ...(signal ? { signal } : {}) }
    )
    if (!response.ok) {
      const body = (await response.text()).slice(0, 2_000)
      if (body.includes('exportSizeLimitExceeded'))
        throw new Error(
          `Google will not convert this ${conversion.label}: the exported file is over Google’s 10 MB export limit. Download it from Drive and import the file instead.`
        )
      throw new Error(
        `Google could not convert this ${conversion.label} (${response.status}). ${body}`
      )
    }
    if (!response.body) throw new Error('Drive export: no response body')
    // Google exports whole documents, so a range is cut here. The buffer is bounded
    // by the 10 MB export limit above.
    if (!range) return response.body as ReadableStream<Uint8Array>
    return bytesStream(new Uint8Array(await response.arrayBuffer()), range)
  }

  async #exportById(
    fileId: string,
    signal?: AbortSignal,
    range?: { start: number; end: number }
  ): Promise<ReadableStream<Uint8Array>> {
    const conversion = await this.#documentType(fileId, signal)
    if (!conversion)
      throw new Error('Drive download failed: not a downloadable file')
    return this.#exportDocument(fileId, conversion, signal, range)
  }

  /** Asks Drive what kind of file this is; remembers document types for the session. */
  async #documentType(
    fileId: string,
    signal?: AbortSignal
  ): Promise<WorkspaceConversion | undefined> {
    const response = await this.#client.get(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=id,mimeType&supportsAllDrives=true`,
      { ...(signal ? { signal } : {}) }
    )
    if (!response.ok)
      throw new Error(`Drive could not identify this file (${response.status})`)
    const resource = await response.json<DriveFileResource>()
    if (
      resource.mimeType.startsWith(WORKSPACE_MIME_PREFIX) &&
      resource.mimeType !== FOLDER_MIME
    ) {
      const conversion = conversionFor(resource.mimeType)
      if (conversion) {
        this.#documents.set(fileId, conversion)
        log.info('{label} is imported as its export: {form}', {
          id: fileId,
          form: conversion.suffix,
          label: conversion.label
        })
      }
      return conversion
    }
    return undefined
  }

  async getMetadata(
    fileId: string,
    relativeDirectory = '',
    selectedRootId?: string
  ): Promise<FileResource> {
    const params = new URLSearchParams({
      fields:
        'id,name,mimeType,size,modifiedTime,md5Checksum,version,parents,trashed',
      supportsAllDrives: 'true'
    })

    const response = await this.#client.get(
      `${DRIVE_API}/files/${fileId}?${params.toString()}`
    )

    if (!response.ok) {
      throw new Error(
        `Drive getMetadata failed: ${response.status} ${await response.text()}`
      )
    }

    const resource = (await response.json()) as DriveFileResource
    // A file in the trash is outside the listing the review read, so reading it would
    // plan a copy of something the person no longer sees.
    if (resource.trashed)
      throw new Error(
        'Google Drive file is in the trash. Review it again before importing.'
      )
    if (selectedRootId !== undefined && resource.parents?.length !== 1)
      throw new Error(
        'Google Drive source parent evidence is ambiguous or missing'
      )
    const homeId =
      selectedRootId === 'root' && resource.parents?.[0] !== 'root'
        ? await this.#myDriveRootId()
        : null
    const normalizeParent = (id: string) =>
      homeId && id === homeId ? 'root' : id
    const parentId = resource.parents?.[0] ?? 'root'
    const file = this.#mapResource(resource, parentId, relativeDirectory)
    if (file) logListing(log, sentByDrive(resource), file)

    if (!file || isFolder(file))
      throw new Error(
        `Drive getMetadata: ${fileId} is not a file or was filtered`
      )

    if (selectedRootId !== undefined) {
      file.parentId = normalizeParent(file.parentId)
      file.path = await currentAncestorPath(
        file,
        selectedRootId,
        async (id) => {
          const folderResponse = await this.#client.get(
            `${DRIVE_API}/files/${encodeURIComponent(id)}?fields=id,name,mimeType,parents&supportsAllDrives=true`
          )
          if (!folderResponse.ok)
            throw new Error('Google Drive ancestry could not be verified')
          const folder = await folderResponse.json<DriveFileResource>()
          if (folder.mimeType !== FOLDER_MIME || folder.parents?.length !== 1)
            throw new Error(
              'Google Drive folder is outside or ambiguous relative to reviewed root'
            )
          return {
            id: folder.id,
            name: folder.name,
            parentId: normalizeParent(folder.parents[0]!)
          }
        }
      )
    }
    return file
  }

  async #myDriveRootId(): Promise<string> {
    const token = this.#session?.accessToken
    if (!token) throw new Error('Google Drive root could not be verified')
    if (this.#homeRoot?.token === token) return this.#homeRoot.id
    const response = await this.#client.get(
      `${DRIVE_API}/files/root?fields=id,mimeType&supportsAllDrives=true`
    )
    // A renewal can land between the request and the answer, which is the client
    // reissuing this call with the token it renewed; the answer belongs to the
    // session that is current now.
    if (!response.ok) throw new Error('Google Drive root could not be verified')
    const root = await response.json<DriveFileResource>()
    if (!root.id || root.mimeType !== FOLDER_MIME)
      throw new Error('Google Drive root could not be verified')
    // Cached only when the session did not change under the request: an answer that
    // arrived after a renewal belongs to a token this call was not issued with.
    const current = this.#session?.accessToken
    if (current === token) this.#homeRoot = { token, id: root.id }
    return root.id
  }

  #mapResource(
    resource: DriveFileResource,
    defaultParentId: string,
    relativeDirectory = ''
  ): ResourceEntry | null {
    const parentId = resource.parents?.[0] ?? defaultParentId

    if (
      resource.mimeType.startsWith(WORKSPACE_MIME_PREFIX) &&
      resource.mimeType !== FOLDER_MIME
    ) {
      const conversion = conversionFor(resource.mimeType)
      // A type Drive cannot convert is reported by the lister, not mapped here.
      if (!conversion) return null
      this.#documents.set(resource.id, conversion)
      // A Workspace document is imported as Google's export of it, so the name and
      // the length on the review screen are not the ones Drive reports.
      log.info('{label} is imported as its export: {form}', {
        id: resource.id,
        form: conversion.suffix,
        label: conversion.label
      })
      // Until review measures it, the size is Google's own export ceiling: a bound the
      // conversion cannot exceed, ahead of any measured length.
      const size = this.#converted.size(resource.id) ?? EXPORT_LIMIT_BYTES
      const name = `${resource.name}${conversion.suffix}`
      const document: FileResource = {
        id: resource.id,
        name,
        path: reviewedChildPath(relativeDirectory, name),
        size: size as FileResource['size'],
        modifiedTime: parseCloudTimestamp(resource.modifiedTime),
        mimeType: conversion.mimeType,
        parentId,
        converted: { from: resource.mimeType, label: conversion.label },
        ...(resource.version ? { revision: resource.version } : {})
      }
      return document
    }

    if (resource.mimeType === FOLDER_MIME) {
      const folder: FolderResource = {
        id: resource.id,
        name: resource.name,
        path: reviewedChildPath(relativeDirectory, resource.name),
        parentId
      }
      return folder
    }

    const file: FileResource = {
      id: resource.id,
      name: resource.name,
      path: reviewedChildPath(relativeDirectory, resource.name),
      size: Number(resource.size ?? 0) as FileResource['size'],
      modifiedTime: parseCloudTimestamp(resource.modifiedTime),
      mimeType: resource.mimeType || null,
      parentId,
      ...(resource.md5Checksum === undefined
        ? {}
        : {
            hash: resource.md5Checksum,
            checksums: [
              { algorithm: 'md5', value: resource.md5Checksum, encoding: 'hex' }
            ]
          }),
      ...(resource.version ? { revision: resource.version } : {})
    }
    return file
  }

  #requestToken(options: { prompt: string }): Promise<AuthSession> {
    if (!this.#interactive) return Promise.reject(new Error(SESSION_EXPIRED))
    if (!googleIdentityAvailable())
      return loadGoogleIdentity().then(() => this.#requestToken(options))
    return new Promise<AuthSession>((resolve, reject) => {
      // No clock on this wait. A window that is open is a person taking as long
      // as they take — an account chooser, a consent screen, a second factor —
      // and Google reports the one thing worth failing for: that the window was
      // closed. A sign-in nobody wants out of is abandoned with the app's own
      // Cancel, which does not need a timer to know it was asked for.
      const startedAt = Date.now()
      log.info('sign-in window requested')
      // A renewal is not a window: GIS posts its answer into the page, so there
      // is nothing for a person to close and nothing for Cancel to reach. Left
      // unbounded it would hold the fetch that asked for it open, and the
      // client arms its retry deadline only after the token arrives.
      const settle = (fn: () => void) => {
        clearTimeout(timer)
        fn()
      }
      // A renewal is not a window: GIS posts its answer into the page, so there
      // is nothing for a person to close and nothing for Cancel to reach. Left
      // unbounded it would hold the fetch that asked for it open, and the
      // client arms its retry deadline only after the token arrives.
      const timer: ReturnType<typeof setTimeout> | undefined =
        options.prompt === ''
          ? setTimeout(() => {
              log.warning('renewal did not answer after {ms} ms', {
                ms: Date.now() - startedAt
              })
              settle(() => reject(new Error(RENEWAL_FAILED)))
            }, RENEWAL_TIMEOUT_MS)
          : undefined
      const tokenClient = (
        globalThis as unknown as {
          google: {
            accounts: {
              oauth2: {
                initTokenClient: (config: {
                  client_id: string
                  scope: string
                  callback: (response: {
                    access_token?: string
                    expires_in?: number
                    scope?: string
                    error?: string
                  }) => void
                  error_callback: (error: {
                    type: string
                    message?: string
                  }) => void
                  prompt?: string
                }) => { requestAccessToken: () => void }
              }
            }
          }
        }
      ).google.accounts.oauth2.initTokenClient({
        client_id: this.#clientId,
        scope: DRIVE_SCOPES.join(' '),
        callback: (response) => {
          log.info('sign-in answered after {ms} ms', {
            ms: Date.now() - startedAt
          })
          if (response.error) {
            settle(() => reject(new Error(`OAuth error: ${response.error}`)))
            return
          }
          if (!response.access_token) {
            settle(() =>
              reject(new Error('OAuth error: no access token returned'))
            )
            return
          }
          const accessToken = response.access_token
          settle(() =>
            resolve({
              accessToken,
              expiresAt: Date.now() + (response.expires_in ?? 3600) * 1000,
              scopes: response.scope?.split(' ') ?? [...DRIVE_SCOPES]
            })
          )
        },
        error_callback: (error) => {
          log.warning('sign-in window error: {type} after {ms} ms', {
            type: error.type,
            ms: Date.now() - startedAt
          })
          // A renewal has no window a person can see, so a close there is not
          // something they did: it means the cached account could not answer.
          if (error.type === 'popup_closed' && options.prompt === '') {
            settle(() => reject(new Error(RENEWAL_FAILED)))
            return
          }
          // The window this build opened was closed by the person: the same
          // sentence every other drive uses, because it is the same event.
          if (error.type === 'popup_closed') {
            settle(() => reject(new Error(SIGN_IN_CANCELLED)))
            return
          }
          settle(() =>
            reject(
              new Error(
                `OAuth error: ${error.type}${error.message ? ` - ${error.message}` : ''}`
              )
            )
          )
        },
        prompt: options.prompt
      })
      tokenClient.requestAccessToken()
    })
  }
}

export const gdrivePlugin: CloudProviderPlugin = {
  name: 'google-drive',
  label: 'Google Drive',
  signIn: () => ({
    kind: SignInKind.Popup,
    consent: {
      title: 'Before you connect Google Drive',
      description:
        'Google will ask you to approve read-only access to your Drive. Here is what that ask means before you see it.',
      points: [
        {
          term: 'What you approve',
          detail:
            'Read-only Google Drive access. Google words it as “See and download all your Google Drive files”.'
        },
        {
          term: 'Why it can’t be narrower',
          detail:
            'To show you a folder tree and copy whole folders, Sozos has to list what is inside them. Google’s narrower option reaches only files you open through Sozos one at a time, so it cannot walk a folder.'
        },
        {
          term: 'What Sozos lists',
          detail:
            'Files you own. Files shared with you are not listed, and “Shared with me” is never copied.'
        },
        {
          term: 'Where your files go',
          detail:
            'Nowhere but this tab. They travel from Google to your Sia app in your browser; there is no Sozos server in between.'
        }
      ],
      submitLabel: 'Continue to Google'
    }
  }),
  configure: (host) => {
    const clientId = host.variable('VITE_GOOGLE_CLIENT_ID')
    if (!clientId) return { refusal: missingVariable('VITE_GOOGLE_CLIENT_ID') }
    return { config: { clientId } }
  },
  create(config?: Record<string, unknown>): CloudProvider {
    if (!config?.clientId || typeof config.clientId !== 'string') {
      throw new Error('gdrivePlugin requires a clientId in config')
    }
    return new GoogleDriveProvider({ clientId: config.clientId })
  }
}
