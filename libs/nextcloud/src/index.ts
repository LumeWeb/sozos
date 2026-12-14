import { getLogger } from '@logtape/logtape'
import { messageOf } from '@sozos/contracts'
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
  ResourceEntry,
  ProviderCapabilities,
  ReadFileExpectation
} from '@sozos/contracts'
import { logListing, logListingEnd, parseCloudTimestamp } from '@sozos/cloud'
import {
  SignInFieldKind,
  SignInKind,
  SourceUnavailable,
  unreachable,
  type CloudProvider,
  type CloudProviderPlugin
} from '@sozos/cloud'

const log = getLogger(['sozos', 'cloud', 'nextcloud'])

const DAV = 'DAV:'
const OC = 'http://owncloud.org/ns'
const MAX_XML_BYTES = 4 * 1024 * 1024
const MAX_RESPONSES = 5_001
const PROPERTIES = `<?xml version="1.0" encoding="UTF-8"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><oc:fileid/><oc:id/><d:resourcetype/><d:getetag/><d:getcontentlength/><d:getcontenttype/><d:getlastmodified/></d:prop></d:propfind>`

type Config = {
  serverUrl: string
  username: string
  appPassword: string
  fetch?: typeof globalThis.fetch
}
type DavEntry = {
  path: string
  fileId: string
  globalId: string
  folder: boolean
  etag: string
  size?: number
  mimeType?: string
  modifiedTime?: number | null
}

/** The fields this build reads from a DAV entry, as the answer held them. */
function sentByDav(row: DavEntry): Record<string, unknown> {
  return {
    path: row.path,
    fileId: row.fileId,
    folder: row.folder,
    etag: row.etag,
    size: row.size,
    mimeType: row.mimeType,
    modifiedTime: row.modifiedTime
  }
}

function validateConfig(config: Config): {
  deployment: string
  root: URL
  authorization: string
  username: string
} {
  if (!config.serverUrl?.trim())
    throw new Error('Nextcloud server URL is required')
  let url: URL
  try {
    url = new URL(config.serverUrl)
  } catch {
    throw new Error('Enter a valid Nextcloud server URL')
  }
  if (
    url.protocol !== 'https:' ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      'Use an HTTPS Nextcloud server URL without credentials or query parameters'
    )
  if (/\/remote\.php\/dav(?:\/|$)/.test(url.pathname))
    throw new Error('Enter the Nextcloud server URL, not its WebDAV files URL')
  if (
    !config.username?.trim() ||
    config.username !== config.username.trim() ||
    /[/:\\]/.test(config.username) ||
    config.username.split('').some((character) => character.charCodeAt(0) < 32)
  )
    throw new Error('Enter your Nextcloud user ID')
  if (!config.appPassword || config.appPassword.length > 8192)
    throw new Error('Enter a valid Nextcloud app password')
  const deployment = `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  const root = new URL(
    `${deployment}/remote.php/dav/files/${encodeURIComponent(config.username)}/`
  )
  const bytes = new TextEncoder().encode(
    `${config.username}:${config.appPassword}`
  )
  const authorization = `Basic ${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))}`
  return { deployment, root, authorization, username: config.username }
}

function pathFromHref(href: string, root: URL): string {
  let target: URL
  try {
    target = new URL(href, root)
  } catch {
    throw new Error('Nextcloud returned an invalid DAV path')
  }
  if (target.origin !== root.origin || target.search || target.hash)
    throw new Error('Nextcloud returned a DAV item outside this server')
  if (target.pathname === root.pathname.slice(0, -1)) return '/'
  if (!target.pathname.startsWith(root.pathname))
    throw new Error('Nextcloud returned a DAV item outside the selected root')
  const tail = target.pathname.slice(root.pathname.length).replace(/\/$/, '')
  if (!tail) return '/'
  let path = ''
  for (const raw of tail.split('/')) {
    let name: string
    try {
      name = decodeURIComponent(raw)
    } catch {
      throw new Error('Nextcloud returned an invalid DAV path')
    }
    path = reviewedChildPath(path.slice(1), name)
  }
  return path
}

function resourceId(fileId: string, path: string): string {
  return `${fileId}:${path}`
}
function idPath(id: string): { fileId: string; path: string } {
  const match = /^([1-9][0-9]*):(\/.*)$/.exec(id)
  if (!match) throw new Error('Invalid Nextcloud item identity')
  let path = ''
  for (const name of match[2]!.slice(1).split('/'))
    path = reviewedChildPath(path.slice(1), name)
  if (path !== match[2]) throw new Error('Invalid Nextcloud item path')
  return { fileId: match[1]!, path }
}
function property(
  prop: Element,
  namespace: string,
  name: string
): string | null {
  const element = prop.getElementsByTagNameNS(namespace, name).item(0)
  return element?.textContent?.trim() ?? null
}
function parseDav(xml: string, root: URL): DavEntry[] {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new Error('Nextcloud returned an unsafe DAV listing')
  const document = new DOMParser().parseFromString(xml, 'application/xml')
  if (
    document.documentElement.namespaceURI !== DAV ||
    document.documentElement.localName !== 'multistatus' ||
    document.getElementsByTagName('parsererror').length
  )
    throw new Error('Nextcloud returned an invalid DAV listing')
  const responses = Array.from(document.documentElement.children)
  if (responses.length > MAX_RESPONSES)
    throw new Error('Nextcloud folder has too many items to check safely')
  return responses.map((response) => {
    if (response.namespaceURI !== DAV || response.localName !== 'response')
      throw new Error('Nextcloud returned an unexpected DAV response')
    const href = response
      .getElementsByTagNameNS(DAV, 'href')
      .item(0)?.textContent
    if (!href) throw new Error('Nextcloud returned a DAV item without a path')
    const path = pathFromHref(href, root)
    const propstats = Array.from(
      response.getElementsByTagNameNS(DAV, 'propstat')
    )
    const good = propstats.filter((stat) =>
      /^HTTP\/\S+ 200(?:\s|$)/.test(property(stat, DAV, 'status') ?? '')
    )
    if (good.length !== 1)
      throw new Error('Nextcloud could not confirm DAV item properties')
    const prop = good[0]!.getElementsByTagNameNS(DAV, 'prop').item(0)
    if (!prop)
      throw new Error('Nextcloud returned a DAV item without properties')
    const fileId = property(prop, OC, 'fileid')
    const globalId = property(prop, OC, 'id')
    const etag = property(prop, DAV, 'getetag')
    if (!fileId || !/^[1-9][0-9]*$/.test(fileId) || !globalId || !etag)
      throw new Error('Nextcloud item identity or revision is unavailable')
    const type = prop.getElementsByTagNameNS(DAV, 'resourcetype').item(0)
    if (!type) throw new Error('Nextcloud item type is unavailable')
    const folder = type.getElementsByTagNameNS(DAV, 'collection').length > 0
    if (folder) return { path, fileId, globalId, folder, etag }
    const sizeText = property(prop, DAV, 'getcontentlength')
    const size = sizeText && /^[0-9]+$/.test(sizeText) ? Number(sizeText) : NaN
    if (!Number.isSafeInteger(size) || size < 0)
      throw new Error('Nextcloud file size is unavailable or invalid')
    const modifiedTime = parseCloudTimestamp(
      property(prop, DAV, 'getlastmodified') ?? undefined
    )
    if (!modifiedTime)
      throw new Error('Nextcloud file modification time is unavailable')
    const content = property(prop, DAV, 'getcontenttype')
    return {
      path,
      fileId,
      globalId,
      folder,
      etag,
      size,
      modifiedTime,
      ...(content === null ? {} : { mimeType: content })
    }
  })
}

async function boundedXml(response: Response): Promise<string> {
  if (!response.body) throw new Error('Nextcloud returned an empty DAV listing')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      // oxlint-disable-next-line no-await-in-loop
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > MAX_XML_BYTES)
        throw new Error('Nextcloud DAV listing exceeds the inspection limit')
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

/**
 * Stock Nextcloud sends no cross-origin headers, so a browser rejects every DAV
 * request before this code sees a response. The fix is on the server: the message
 * names the origin to allow and the two ways admins usually do it.
 */
function crossOriginHelp(): string {
  const origin =
    typeof globalThis.location?.origin === 'string'
      ? globalThis.location.origin
      : null
  return `Couldn’t reach this server’s WebDAV endpoint from your browser. Stock Nextcloud won’t allow WebDAV from another site like ${origin ?? 'this app'}, so an admin has to allow it, for example with the WebAppPassword app or a proxy rule. Check the server URL too.`
}

export class NextcloudProvider implements CloudProvider {
  readonly name = 'nextcloud'
  readonly capabilities: ProviderCapabilities = {
    // Servers and reverse proxies differ; full reads can be streamed and cancelled.
    supportsRangeRequests: false
  }
  #fetch: typeof globalThis.fetch
  #root: URL
  #deployment: string
  #authorization: string
  #username: string
  #rootFileId: string | null = null
  #rootGlobalId: string | null = null
  #versions = new Map<string, string>()
  #session: AuthSession | null = null

  constructor(config: Config) {
    const validated = validateConfig(config)
    this.#fetch = config.fetch ?? globalThis.fetch.bind(globalThis)
    this.#root = validated.root
    this.#deployment = validated.deployment
    this.#authorization = validated.authorization
    this.#username = validated.username
  }

  #url(path: string, folder = false): URL {
    if (path === '/') return new URL(this.#root)
    let url = this.#root.href
    for (const name of path.slice(1).split('/')) {
      reviewedChildPath('', name)
      url += `${encodeURIComponent(name)}/`
    }
    return new URL(folder ? url : url.slice(0, -1))
  }

  async #request(
    url: URL,
    init: RequestInit,
    // An inspection asks about one path, and a path that became a folder answers with
    // a redirect to its collection. Following it lets the caller see the folder and
    // report a changed source, instead of a reachability error naming server setup.
    redirect: 'error' | 'follow' = 'error'
  ): Promise<Response> {
    try {
      const headers = new Headers(init.headers)
      headers.set('Authorization', this.#authorization)
      const response = await this.#fetch(url.href, {
        ...init,
        redirect,
        credentials: 'omit',
        cache: 'no-store',
        headers
      })
      // A refused credential is about the account, not about the path this request
      // named, so it is the failure a caller stops on.
      if (response.status === 401)
        throw new SourceUnavailable(401, {
          message: 'Nextcloud rejected this user ID or app password'
        })
      // A 403 is this account being refused one path — a share it may not read, a
      // folder without permission — which copying the rest survives. A body this call
      // refuses is not left open, because the caller never sees the response.
      if (response.status === 403) {
        await response.body?.cancel().catch(() => {})
        throw new Error(
          'Nextcloud will not let this account read that path. Check its permissions.'
        )
      }
      return response
    } catch (error) {
      if (unreachable(error)) {
        // The sentence that replaces this one guesses between a missing CORS rule and
        // a browser that cannot reach the server at all. The guess needs the evidence
        // to be checkable afterwards.
        log.warning(
          'a Nextcloud request failed before it was answered: {message}',
          {
            message: messageOf(error)
          }
        )
        throw new SourceUnavailable(0, {
          cause: error,
          message: crossOriginHelp()
        })
      }
      throw error
    }
  }

  async #propfind(
    path: string,
    depth: 0 | 1,
    signal?: AbortSignal,
    folder = depth === 1
  ): Promise<DavEntry[]> {
    const response = await this.#request(
      this.#url(path, folder),
      {
        method: 'PROPFIND',
        ...(signal ? { signal } : {}),
        headers: {
          Depth: String(depth),
          'Content-Type': 'application/xml; charset=utf-8'
        },
        body: PROPERTIES
      },
      'follow'
    )
    if (response.status !== 207) {
      await response.body?.cancel().catch(() => {})
      throw new Error(`Nextcloud WebDAV inspection failed (${response.status})`)
    }
    return parseDav(await boundedXml(response), this.#root)
  }
  async #single(
    path: string,
    folder = false,
    signal?: AbortSignal
  ): Promise<DavEntry> {
    const rows = await this.#propfind(path, 0, signal, folder)
    if (rows.length !== 1 || rows[0]!.path !== path)
      throw new Error('Nextcloud item identity or root could not be verified')
    return rows[0]!
  }
  #connected(): void {
    if (!this.#session || !this.#rootFileId)
      throw new Error('Connect Nextcloud before browsing its files')
  }

  async authenticate(signal?: AbortSignal): Promise<AuthSession> {
    this.#session = null
    this.#rootFileId = null
    this.#rootGlobalId = null
    this.#versions.clear()
    const rows = await this.#propfind('/', 0, signal)
    if (signal?.aborted) throw new Error('Nextcloud connection cancelled')
    if (rows.length !== 1 || rows[0]!.path !== '/' || !rows[0]!.folder)
      throw new Error('Nextcloud root could not be verified')
    this.#rootFileId = rows[0]!.fileId
    this.#rootGlobalId = rows[0]!.globalId
    this.#session = {
      // Local connection marker only. The Basic credential stays on this provider in memory.
      accessToken: crypto.randomUUID(),
      expiresAt: Number.MAX_SAFE_INTEGER,
      scopes: ['webdav:read']
    }
    return this.#session
  }

  async refreshAuth(): Promise<AuthSession> {
    this.#connected()
    const root = await this.#single('/')
    if (
      !root.folder ||
      root.fileId !== this.#rootFileId ||
      root.globalId !== this.#rootGlobalId
    )
      throw new Error(
        'Nextcloud source changed. Reconnect and review before importing.'
      )
    return this.#session!
  }

  async describe(root: string): Promise<EndpointBinding> {
    this.#connected()
    if (root !== 'root')
      throw new Error('Nextcloud selected root is unsupported')
    await this.refreshAuth()
    const binding = {
      adapter: this.name,
      deployment: this.#deployment,
      principal: this.#username,
      namespace: this.#rootGlobalId!,
      root: 'root'
    }
    if (!validBinding(binding))
      throw new Error('Nextcloud source binding is invalid')
    return binding
  }

  async *listFolder(
    folderId: string,
    relativeDirectory = ''
  ): AsyncIterable<ResourceEntry> {
    this.#connected()
    const folder =
      folderId === 'root'
        ? { path: '/', fileId: this.#rootFileId! }
        : idPath(folderId)
    if (relativeDirectory !== (folder.path === '/' ? '' : folder.path.slice(1)))
      throw new Error('Nextcloud folder path changed')
    const rows = await this.#propfind(folder.path, 1)
    const self = rows.filter((row) => row.path === folder.path)
    if (
      self.length !== 1 ||
      self[0]!.fileId !== folder.fileId ||
      !self[0]!.folder
    )
      throw new Error('Nextcloud folder identity could not be verified')
    const ids = new Set<string>()
    const paths = new Set<string>()
    let sent = 0
    for (const row of rows) {
      if (row.path === folder.path) continue
      const relative = row.path.slice(
        folder.path === '/' ? 1 : folder.path.length + 1
      )
      if (!relative || relative.includes('/'))
        throw new Error('Nextcloud returned a nested or ambiguous DAV child')
      const path = reviewedChildPath(relativeDirectory, relative)
      if (path !== row.path) throw new Error('Nextcloud child path changed')
      const id = resourceId(row.fileId, path)
      const common = { id, parentId: folderId, path, name: relative }
      const child: ResourceEntry = row.folder
        ? (common as FolderResource)
        : ({
            ...common,
            size: row.size! as ByteSize,
            modifiedTime: row.modifiedTime!,
            mimeType: row.mimeType ?? null,
            revision: row.etag
          } as FileResource)
      if (!row.folder) this.#versions.set(id, row.etag)
      // What the DAV answer said about the child, next to what was read from it.
      logListing(log, sentByDav(row), child)
      sent++
      yield checkListingChild(child, folderId, ids, paths)
    }
    // A PROPFIND is one answer, so the rows it returned are both what the drive
    // sent and the only page there is.
    logListingEnd(log, 'nextcloud', {
      asked: JSON.stringify(folder.path),
      pages: 1,
      answered: rows.length,
      sent
    })
  }

  async getMetadata(
    fileId: string,
    relativeDirectory = '',
    selectedRootId?: string
  ): Promise<FileResource> {
    this.#connected()
    if (selectedRootId !== undefined && selectedRootId !== 'root')
      throw new Error('Nextcloud selected root is unsupported')
    const expected = idPath(fileId)
    // A caller holding only an id cannot supply the directory, and the id carries the
    // whole path, so the comparison applies only when one was given.
    if (
      relativeDirectory !== '' &&
      relativeDirectory !==
        expected.path.slice(1, expected.path.lastIndexOf('/'))
    )
      throw new Error('Nextcloud file path changed')
    const row = await this.#single(expected.path)
    if (row.folder || row.fileId !== expected.fileId)
      throw new Error('Nextcloud file identity changed')
    const parentPath =
      expected.path.slice(0, expected.path.lastIndexOf('/')) || '/'
    const parent = await this.#single(parentPath, true)
    if (
      !parent.folder ||
      (parentPath === '/' && parent.fileId !== this.#rootFileId)
    )
      throw new Error('Nextcloud file ancestry changed')
    const parentId =
      parentPath === '/' ? 'root' : resourceId(parent.fileId, parentPath)
    this.#versions.set(fileId, row.etag)
    return {
      id: fileId,
      name: expected.path.slice(expected.path.lastIndexOf('/') + 1),
      parentId,
      path: expected.path,
      size: row.size! as ByteSize,
      modifiedTime: row.modifiedTime!,
      mimeType: row.mimeType ?? null,
      revision: row.etag
    }
  }

  async readFile(
    fileId: string,
    range?: { start: number; end: number },
    signal?: AbortSignal,
    expected?: ReadFileExpectation
  ): Promise<ReadableStream<Uint8Array>> {
    this.#connected()
    const { path, fileId: expectedId } = idPath(fileId)
    // The revision comes from review, never from a fresh look: read here, a file
    // replaced since would be recorded and then compared with itself.
    const reviewed = expected?.revision ?? this.#versions.get(fileId)
    const current = await this.#single(path, false, signal)
    // A read with no revision to check is a sample taken before review records one.
    // It is answered with the source as it is, and nothing is recorded, so the
    // conditional below cannot pass on a comparison with itself.
    if (
      current.folder ||
      current.fileId !== expectedId ||
      (reviewed !== undefined && current.etag !== reviewed)
    )
      throw new Error(
        'Nextcloud source file changed. Review it again before importing.'
      )
    if (
      range &&
      (!Number.isSafeInteger(range.start) ||
        !Number.isSafeInteger(range.end) ||
        range.start < 0 ||
        range.end < range.start)
    )
      throw new Error('Invalid Nextcloud byte range')
    const headers: Record<string, string> = {
      'If-Match': reviewed ?? current.etag
    }
    if (range) headers.Range = `bytes=${range.start}-${range.end}`
    const response = await this.#request(this.#url(path), {
      method: 'GET',
      headers,
      ...(signal ? { signal } : {})
    })
    if (response.status === 412 || response.status === 404)
      throw new Error(
        'Nextcloud source file changed. Review it again before importing.'
      )
    if (range && response.status !== 206) {
      await response.body?.cancel().catch(() => {})
      throw new Error(
        'Nextcloud did not confirm the requested partial file read'
      )
    }
    if (!range && response.status !== 200) {
      await response.body?.cancel().catch(() => {})
      throw new Error(`Nextcloud download failed (${response.status})`)
    }
    if (
      range &&
      response.headers.get('Content-Range') !==
        `bytes ${range.start}-${range.end}/*` &&
      !new RegExp(`^bytes ${range.start}-${range.end}/[0-9]+$`).test(
        response.headers.get('Content-Range') ?? ''
      )
    ) {
      await response.body?.cancel().catch(() => {})
      throw new Error('Nextcloud returned an unverified partial file read')
    }
    if (!response.body) throw new Error('Nextcloud did not return file bytes')
    return response.body
  }
}

export const nextcloudPlugin: CloudProviderPlugin = {
  name: 'nextcloud',
  label: 'Nextcloud',
  signIn: (host) => ({
    kind: SignInKind.Prompt,
    prompt: {
      title: 'Connect to Nextcloud',
      description:
        'Enter your server address and an app password. Your main account password isn’t needed.',
      fields: [
        {
          name: 'serverUrl',
          label: 'Server URL',
          kind: SignInFieldKind.Url,
          autoComplete: 'url',
          placeholder: 'https://cloud.example.com'
        },
        {
          name: 'username',
          label: 'Nextcloud user ID',
          kind: SignInFieldKind.Text,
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
        `Stock Nextcloud won’t allow WebDAV from another site, so this server has to allow ${host.origin} first, for example with the WebAppPassword app or a proxy rule. Sozos won’t save your app password.`
      ],
      submitLabel: 'Connect to server'
    }
  }),
  create(config?: Record<string, unknown>): CloudProvider {
    if (typeof config?.serverUrl !== 'string')
      throw new Error('Nextcloud server URL is required')
    if (
      typeof config.username !== 'string' ||
      typeof config.appPassword !== 'string'
    )
      throw new Error('Enter your Nextcloud user ID and app password')
    return new NextcloudProvider({
      serverUrl: config.serverUrl,
      username: config.username,
      appPassword: config.appPassword,
      ...(typeof config.fetch === 'function'
        ? { fetch: config.fetch as typeof globalThis.fetch }
        : {})
    })
  }
}
