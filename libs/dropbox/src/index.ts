import { getLogger } from '@logtape/logtape'
import { reviewedChildPath, checkListingChild } from '@sozos/contracts'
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
import type {
  CloudProvider,
  CloudProviderPlugin,
  KyInstance
} from '@sozos/cloud'
import {
  bytesStream,
  ConvertedBytes,
  createAuthenticatedClient,
  isConverted,
  logListing,
  logListingEnd,
  missingVariable,
  openOAuthPopup,
  parseCloudTimestamp,
  SignInKind
} from '@sozos/cloud'

const DROPBOX_AUTH_URL = 'https://www.dropbox.com/oauth2/authorize'
/** This plugin's own identity: the channel its callback signs, and its name. */
const DROPBOX = { name: 'dropbox', label: 'Dropbox' } as const
const DROPBOX_TOKEN_URL = 'https://api.dropboxapi.com/oauth2/token'
const DROPBOX_API_URL = 'https://api.dropboxapi.com/2'
const DROPBOX_CONTENT_URL = 'https://content.dropboxapi.com/2'

interface DropboxConfig {
  clientId: string
  redirectUri: string
  fetch?: typeof globalThis.fetch
}

interface DropboxMediaInfo {
  '.tag': string
  metadata?: {
    '.tag': string
  }
}

interface DropboxExportInfo {
  export_as?: string
  export_options?: string[]
}

interface DropboxFileMetadata {
  '.tag': 'file'
  name: string
  path_lower: string | null
  path_display: string | null
  id: string
  client_modified: string
  server_modified: string
  rev?: string
  size: number
  content_hash?: string | null
  media_info?: DropboxMediaInfo
  is_downloadable?: boolean
  export_info?: DropboxExportInfo
}

/**
 * Dropbox documents are not files: `is_downloadable` is false and the bytes come
 * from `/files/export` in whichever format `export_info` names. Paper has no Word
 * form, so it converts to Markdown.
 */
interface DropboxConversion {
  suffix: string
  mimeType: string
  label: string
}
const DROPBOX_EXPORTS: Readonly<
  Record<string, Omit<DropboxConversion, 'label'>>
> = {
  docx: {
    suffix: '.docx',
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  },
  xlsx: {
    suffix: '.xlsx',
    mimeType:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  },
  pptx: {
    suffix: '.pptx',
    mimeType:
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  },
  markdown: { suffix: '.md', mimeType: 'text/markdown' },
  html: { suffix: '.html', mimeType: 'text/html' },
  plain_text: { suffix: '.txt', mimeType: 'text/plain' },
  txt: { suffix: '.txt', mimeType: 'text/plain' }
}
/** Extensions Dropbox gives its own documents; the export replaces them. */
const DROPBOX_DOCUMENT_SUFFIXES = [
  '.paper',
  '.papert',
  '.gdoc',
  '.gsheet',
  '.gslides',
  '.binder'
]
interface DropboxFolderMetadata {
  '.tag': 'folder'
  name: string
  path_lower: string | null
  path_display: string | null
  id: string
}

type DropboxMetadata = DropboxFileMetadata | DropboxFolderMetadata

interface DropboxListFolderResponse {
  entries: DropboxMetadata[]
  cursor: string
  has_more: boolean
}

function generateRandomString(length: number): string {
  const chars =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~'
  const values = new Uint8Array(length)
  crypto.getRandomValues(values)
  let result = ''
  for (let i = 0; i < length; i++) {
    result += chars[values[i]! % chars.length]
  }
  return result
}

async function sha256Base64Url(input: string): Promise<string> {
  const data = new TextEncoder().encode(input)
  const hash = await crypto.subtle.digest('SHA-256', data)
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

const HOME_HEADER = {
  'Dropbox-API-Path-Root': JSON.stringify({ '.tag': 'home' })
}
const READ_SCOPES = [
  'files.metadata.read',
  'files.content.read',
  'account_info.read'
]
const ROOT = 'root' // Local alias for HOME, never root_namespace_id/team root.
function parentPath(path: string) {
  return path.slice(0, path.lastIndexOf('/'))
}
function pathParts(path: unknown): string[] {
  if (typeof path !== 'string' || !path.startsWith('/') || path === '/')
    throw new Error('Dropbox HOME path evidence is missing or ambiguous')
  const parts = path.slice(1).split('/')
  for (const part of parts) reviewedChildPath('', part)
  return parts
}
// Compare ordinary Unicode casing without changing reviewed names or paths.
// Standard non-locale lowercase falls short of Dropbox's folding and normalization.
function lowercaseForComparison(path: string) {
  return path.toLowerCase()
}
function metadata(value: unknown): DropboxMetadata {
  if (!value || typeof value !== 'object')
    throw new Error('Dropbox metadata evidence is unavailable')
  const entry = value as DropboxMetadata
  if (
    !['file', 'folder'].includes(entry['.tag']) ||
    typeof entry.id !== 'string' ||
    !entry.id.startsWith('id:') ||
    entry.id.length <= 3 ||
    typeof entry.name !== 'string'
  )
    throw new Error('Unsupported Dropbox metadata identity')
  reviewedChildPath('', entry.name)
  const display = pathParts(entry.path_display)
  const lower = pathParts(entry.path_lower)
  if (
    display.at(-1) !== entry.name ||
    display.length !== lower.length ||
    lowercaseForComparison(entry.name) !== lower.at(-1)
  )
    throw new Error('Dropbox HOME path evidence is ambiguous')
  return entry
}
function conversionFor(
  entry: DropboxFileMetadata
): DropboxConversion | undefined {
  const format = entry.export_info?.export_as
  if (!format) return undefined
  // A server-supplied format is a string from the wire, so it can name a prototype
  // member. Only the table's own entries are conversions.
  if (!Object.hasOwn(DROPBOX_EXPORTS, format)) return undefined
  const exported = DROPBOX_EXPORTS[format]
  if (!exported) return undefined
  return {
    ...exported,
    label:
      entry.name.toLowerCase().endsWith('.paper') ||
      entry.name.toLowerCase().endsWith('.papert')
        ? 'Dropbox Paper doc'
        : 'Dropbox document'
  }
}

/** `Notes.paper` becomes `Notes.md`: the export replaces Dropbox's own extension. */
const log = getLogger(['sozos', 'cloud', 'dropbox'])

function convertedName(name: string, suffix: string): string {
  const lower = name.toLowerCase()
  const original = DROPBOX_DOCUMENT_SUFFIXES.find((extension) =>
    lower.endsWith(extension)
  )
  return original
    ? `${name.slice(0, -original.length)}${suffix}`
    : `${name}${suffix}`
}

/**
 * The fields this build reads from a Dropbox answer, as Dropbox sent them.
 *
 * A folder carries no length or hash, and leaving those out here would make a
 * missing field read like an empty one.
 */
function sentByDropbox(entry: DropboxMetadata): Record<string, unknown> {
  const file = entry['.tag'] === 'file' ? entry : undefined
  return {
    tag: entry['.tag'],
    name: entry.name,
    path_lower: entry.path_lower,
    size: file?.size,
    server_modified: file?.server_modified,
    content_hash: file?.content_hash,
    is_downloadable: file?.is_downloadable
  }
}

function mapDropboxItem(
  entry: DropboxMetadata,
  relativeDirectory: string,
  parentId: string,
  measured?: number
): ResourceEntry {
  if (entry['.tag'] === 'folder') {
    const folder: FolderResource = {
      id: entry.id,
      name: entry.name,
      path: reviewedChildPath(relativeDirectory, entry.name),
      parentId
    }
    return folder
  }

  const file = entry as DropboxFileMetadata
  const conversion =
    file.is_downloadable === false ? conversionFor(file) : undefined
  if (conversion) {
    const name = convertedName(file.name, conversion.suffix)
    // A document takes the name its export replaces, so the file a person picked
    // and the file they get do not share a suffix. That is a decision, not a copy.
    log.info('{label} is imported as its export: {form}', {
      id: file.id,
      form: conversion.suffix,
      label: conversion.label
    })
    const document: FileResource = {
      id: file.id,
      name,
      path: reviewedChildPath(relativeDirectory, name),
      // Dropbox reports the placeholder's size, not the export's. Until review
      // measures it, the length is unknown and only the form is settled.
      size: (measured ?? 0) as FileResource['size'],
      modifiedTime: parseCloudTimestamp(file.server_modified),
      mimeType: conversion.mimeType,
      parentId,
      converted: { from: 'dropbox-document', label: conversion.label },
      ...(file.rev === undefined ? {} : { revision: file.rev })
    }
    return document
  }
  const cloudFile: FileResource = {
    id: file.id,
    name: file.name,
    path: reviewedChildPath(relativeDirectory, entry.name),
    size: file.size as ByteSize,
    modifiedTime: parseCloudTimestamp(file.server_modified),
    mimeType: null,
    parentId,
    ...(file.content_hash == null
      ? {}
      : {
          hash: file.content_hash,
          checksums: [
            {
              algorithm: 'dropbox_content_hash',
              value: file.content_hash,
              encoding: 'hex'
            }
          ]
        }),
    ...(file.rev === undefined ? {} : { revision: file.rev })
  }
  return cloudFile
}

export class DropboxProvider implements CloudProvider {
  readonly name = DROPBOX.name
  readonly capabilities: ProviderCapabilities = {
    // Dropbox's download endpoint does not answer a Range request.
    supportsRangeRequests: false
  }

  #clientId: string
  #redirectUri: string
  #session: AuthSession | null = null
  #client: KyInstance
  #fetchFn: typeof globalThis.fetch
  // Lifetime pin: reconnect with a new provider, never relabel existing work.
  #home: { account: string; namespace: string } | null = null
  #verifiedToken: string | null = null
  /** Document types seen by id, so a resumed session can export without relisting. */
  #documents = new Map<string, DropboxConversion>()
  /**
   * Measured export lengths, and the bytes behind them while they fit.
   *
   * Kept for the session: review records these lengths, a recheck must agree with
   * the plan it is checking, and the write reuses the export review paid for.
   */
  #converted = new ConvertedBytes()

  constructor(config: DropboxConfig) {
    this.#clientId = config.clientId
    this.#redirectUri = config.redirectUri
    this.#fetchFn =
      config.fetch ?? ((input, init) => globalThis.fetch(input, init))
    this.#client = createAuthenticatedClient({
      provider: 'dropbox',
      fetch: this.#fetchFn,
      getAccessToken: () => {
        this.#scopes()
        if (this.#session!.accessToken !== this.#verifiedToken)
          throw new Error(
            'Your Dropbox connection changed. Reconnect before reading files.'
          )
        return this.#session!.accessToken
      },
      onUnauthorized: async () => {
        const session = await this.refreshAuth()
        await this.#account(false)
        return session.accessToken
      }
    })
  }

  #sessionGuard() {
    const original = this.#session
    const access = original?.accessToken,
      refresh = original?.refreshToken
    const expiry = original?.expiresAt,
      scopes = JSON.stringify(original?.scopes)
    return () => {
      if (
        this.#session !== original ||
        original?.accessToken !== access ||
        original?.refreshToken !== refresh ||
        original?.expiresAt !== expiry ||
        JSON.stringify(original?.scopes) !== scopes
      )
        throw new Error(
          'Your Dropbox connection changed while signing in. The old response was ignored. Reconnect Dropbox.'
        )
    }
  }
  async authenticate(signal?: AbortSignal): Promise<AuthSession> {
    if (!this.#clientId || !this.#redirectUri)
      throw new Error('Dropbox requires a clientId and redirectUri')
    const assertCurrent = this.#sessionGuard()
    const codeVerifier = generateRandomString(128)
    const codeChallenge = await sha256Base64Url(codeVerifier)
    const state = `dropbox.${generateRandomString(32)}`

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.#clientId,
      redirect_uri: this.#redirectUri,
      scope: READ_SCOPES.join(' '),
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state
    })

    const authUrl = `${DROPBOX_AUTH_URL}?${params.toString()}`

    const code = await openOAuthPopup(
      DROPBOX,
      authUrl,
      this.#redirectUri,
      state,
      signal
    )
    const session = await this.#exchangeCode(code, codeVerifier)
    assertCurrent()
    this.#session = session
    return session
  }

  #scopes() {
    if (
      !this.#session ||
      !Array.isArray(this.#session.scopes) ||
      !READ_SCOPES.every((scope) => this.#session!.scopes.includes(scope))
    )
      throw new Error(
        'Dropbox needs files.metadata.read, files.content.read, and account_info.read. Once the app enables these read-only permissions, reconnect and consent again.'
      )
  }
  async #account(
    allowRefresh = true,
    signal?: AbortSignal
  ): Promise<{ account: string; namespace: string }> {
    this.#scopes()
    const session = this.#session!
    const token = session.accessToken
    const assertSession = () => {
      if (this.#session !== session || this.#session.accessToken !== token)
        throw new Error(
          'Your Dropbox connection changed while checking your account. Reconnect and review your files again.'
        )
    }
    const response = await this.#fetchFn(
      `${DROPBOX_API_URL}/users/get_current_account`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        ...(signal ? { signal } : {})
      }
    )
    assertSession()
    if (
      response.status === 401 &&
      allowRefresh &&
      this.#session?.refreshToken
    ) {
      await this.refreshAuth()
      return this.#account(false, signal)
    }
    if (!response.ok)
      throw new Error(
        `Dropbox couldn't verify your account and home folder (${response.status}). Reconnect and allow read-only account access.`
      )
    const account = (await response.json()) as {
      account_id?: unknown
      disabled?: unknown
      root_info?: {
        '.tag'?: unknown
        home_namespace_id?: unknown
        root_namespace_id?: unknown
      }
    }
    const text = (v: unknown): v is string =>
      typeof v === 'string' && v.trim() !== ''
    const root = account?.root_info
    if (
      !text(account?.account_id) ||
      account.disabled !== false ||
      !root ||
      !['user', 'team'].includes(String(root['.tag'])) ||
      !text(root.home_namespace_id) ||
      !text(root.root_namespace_id)
    )
      throw new Error(
        'Dropbox couldn’t verify your account and home folder. Reconnect and consent to account_info.read again.'
      )
    const current = {
      account: account.account_id,
      namespace: root.home_namespace_id
    }
    if (
      this.#home &&
      (this.#home.account !== current.account ||
        this.#home.namespace !== current.namespace)
    )
      throw new Error(
        'Your Dropbox account or home folder changed. Reconnect and review your files again.'
      )
    assertSession()
    this.#home ??= current
    this.#verifiedToken = token
    return current
  }
  async #rpc(
    operation: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<unknown> {
    const response = await this.#client.post(
      `${DROPBOX_API_URL}/${operation}`,
      { headers: HOME_HEADER, json: args, ...(signal ? { signal } : {}) }
    )
    if (!response.ok)
      throw new Error(
        `Dropbox couldn't complete ${operation.split('/').at(-1)} for your home folder (${response.status}). Reconnect or check permissions. Sozos won't switch to another folder.`
      )
    return response.json()
  }
  async #metadata(selector: string, signal?: AbortSignal) {
    if (!(selector.startsWith('id:') || selector.startsWith('/')))
      throw new Error('Unsupported Dropbox HOME file/folder selector')
    const entry = metadata(
      await this.#rpc(
        'files/get_metadata',
        {
          path: selector,
          include_media_info: true
        },
        signal
      )
    )
    if (
      selector.startsWith('/') &&
      lowercaseForComparison(selector) !== entry.path_lower
    )
      throw new Error(
        'Dropbox metadata path selector mismatch or unverified Unicode case mapping'
      )
    if (selector.startsWith('id:') && entry.id !== selector)
      throw new Error('Dropbox metadata identity mismatch')
    return entry
  }
  async #homeEntry(selector: string, signal?: AbortSignal) {
    const entry = await this.#metadata(selector, signal)
    // IDs may outlive mounts. A path-based lookup rooted explicitly in HOME
    // must resolve to the same ID, from the same namespace.
    if (selector !== entry.path_lower) {
      const located = await this.#metadata(entry.path_lower!, signal)
      if (
        located.id !== entry.id ||
        located.path_lower !== entry.path_lower ||
        located.name !== entry.name ||
        located['.tag'] !== entry['.tag']
      )
        throw new Error('Dropbox entry is outside or ambiguous within HOME')
      return located
    }
    return entry
  }
  async #folder(selector: string, signal?: AbortSignal) {
    const folder = await this.#homeEntry(selector, signal)
    if (folder['.tag'] !== 'folder')
      throw new Error('Dropbox selected root/parent is not a folder')
    return folder
  }
  async *searchFiles(
    query: string,
    signal?: AbortSignal
  ): AsyncIterable<FileResource> {
    if (!query.trim()) return
    await this.#account(true, signal)
    const ids = new Set<string>()
    const cursors = new Set<string>()
    let response = (await this.#rpc(
      'files/search_v2',
      {
        query: query.trim(),
        options: {
          path: '',
          filename_only: true,
          file_status: 'active',
          max_results: 100
        }
      },
      signal
    )) as {
      matches?: {
        metadata?: {
          '.tag'?: string
          metadata?: { id?: string; '.tag'?: string }
        }
      }[]
      has_more?: boolean
      cursor?: string
    }
    for (;;) {
      if (signal?.aborted) return
      if (!Array.isArray(response.matches))
        throw new Error('Invalid Dropbox search results')
      for (const match of response.matches) {
        if (signal?.aborted) return
        // Search answers with folders too, and a folder is not something to copy.
        // The tag sits beside the id in some answers and one level up in others,
        // so a match with no tag at all is left to the metadata check below.
        const tag =
          match.metadata?.metadata?.['.tag'] ?? match.metadata?.['.tag']
        if (tag !== undefined && tag !== 'file') continue
        const id = match.metadata?.metadata?.id
        if (!id) throw new Error('Invalid Dropbox search result')
        // Dropbox can answer the same file twice across pages; the second answer is
        // the file the caller already has.
        if (ids.has(id)) continue
        ids.add(id)
        let resolved: FileResource
        try {
          // oxlint-disable-next-line no-await-in-loop
          resolved = await this.getMetadata(id, '', ROOT, signal)
        } catch (cause) {
          // Search answers with folders and with entries that are not files. One of
          // those is not a reason to end the walk: a caller asked what matches, and
          // a match that cannot be copied is left out.
          if (
            !/not a file|unsupported or|Unsupported|ambiguous|outside|not downloadable/.test(
              cause instanceof Error ? cause.message : ''
            )
          )
            throw cause
          continue
        }
        if (resolved.id !== id)
          throw new Error('Dropbox search identity changed')
        if (signal?.aborted) return
        yield resolved
      }
      if (!response.has_more) break
      if (!response.cursor || cursors.has(response.cursor))
        throw new Error('Dropbox search cursor did not advance')
      cursors.add(response.cursor)
      // oxlint-disable-next-line no-await-in-loop
      response = (await this.#rpc(
        'files/search/continue_v2',
        { cursor: response.cursor },
        signal
      )) as typeof response
    }
  }

  async *listFolder(
    folderId: string,
    relativeDirectory = '',
    onUnsupported?: (message: string) => void
  ): AsyncIterable<ResourceEntry> {
    await this.#account()
    const folder =
      folderId === ROOT || folderId === ''
        ? undefined
        : await this.#folder(folderId)
    const parentId = folder?.id ?? ROOT
    const lower = folder?.path_lower ?? ''
    const ids = new Set<string>(),
      paths = new Set<string>(),
      // A destination that ignores case — macOS and Windows both do — would let the
      // export replace a stored file whose name differs only by case.
      foldedPaths = new Set<string>()
    let data = (await this.#rpc('files/list_folder', {
      path: folder?.id ?? '',
      include_media_info: true,
      recursive: false
    })) as DropboxListFolderResponse
    // One page at a time: the next request carries the cursor this page returned.
    // The cursors are kept because a server that repeats one would otherwise be
    // a loop with no end and no output: the same guard the search walk has.
    const seenCursors = new Set<string>()
    const converted: ResourceEntry[] = []
    const asked = JSON.stringify(folder?.id ?? '')
    let pagesRead = 0
    let answered = 0
    let sent = 0
    for (;;) {
      pagesRead++
      answered += data.entries.length
      for (const raw of data.entries) {
        const entry = metadata(raw)
        if (parentPath(entry.path_lower!) !== lower)
          throw new Error(
            'Dropbox listing contains an ambiguous/outside HOME parent path'
          )
        if (
          entry['.tag'] === 'file' &&
          entry.is_downloadable === false &&
          !conversionFor(entry)
        ) {
          // A document Dropbox will neither download nor export is left out and
          // reported in a return value; a diagnostic nobody collects is not printed.
          onUnsupported?.(
            `Skipping non-downloadable file: ${entry.name} (${entry.id})`
          )
          continue
        }
        const item = mapDropboxItem(
          entry,
          relativeDirectory,
          parentId,
          this.#converted.size(entry.id)
        )
        // What Dropbox said about the entry, next to what the mapping read from it.
        logListing(log, sentByDropbox(entry), item)
        // A converted document takes the name its export replaces, and a stored file
        // carrying that name can arrive on any page, so converted entries are named
        // after the walk rather than where the page put them.
        if (isConverted(item)) {
          const conversion =
            entry['.tag'] === 'file' ? conversionFor(entry) : undefined
          if (conversion) this.#documents.set(entry.id, conversion)
          converted.push(item)
          continue
        }
        foldedPaths.add(lowercaseForComparison(item.name))
        sent++
        yield checkListingChild(item, parentId, ids, paths)
      }
      if (!data.has_more) break
      if (!data.cursor || seenCursors.has(data.cursor))
        throw new Error('Dropbox listing cursor did not advance')
      seenCursors.add(data.cursor)
      // oxlint-disable-next-line no-await-in-loop
      await this.#account()
      // oxlint-disable-next-line no-await-in-loop
      data = (await this.#rpc('files/list_folder/continue', {
        cursor: data.cursor
      })) as DropboxListFolderResponse
    }

    // A stored file claims the name it has in Dropbox; the export that would land
    // on it is reported instead of replacing it.
    for (const item of converted) {
      if (foldedPaths.has(lowercaseForComparison(item.name))) {
        onUnsupported?.(
          `${JSON.stringify(item.name)} was skipped: this folder already has a file with that name, and the exported document would replace it.`
        )
        continue
      }
      foldedPaths.add(lowercaseForComparison(item.name))
      sent++
      yield checkListingChild(item, parentId, ids, paths)
    }
    logListingEnd(log, 'dropbox', { asked, pages: pagesRead, answered, sent })
  }
  async describe(root: string): Promise<EndpointBinding> {
    const home = await this.#account()
    const selected =
      root === ROOT || root === '' ? undefined : await this.#folder(root)
    return {
      adapter: this.name,
      deployment: DROPBOX_API_URL,
      principal: home.account,
      namespace: home.namespace,
      root: selected?.id ?? ROOT
    }
  }
  async getMetadata(
    fileId: string,
    _relativeDirectory = '',
    selectedRootId = ROOT,
    signal?: AbortSignal
  ): Promise<FileResource> {
    await this.#account(true, signal)
    const entry = await this.#homeEntry(fileId, signal)
    if (entry['.tag'] !== 'file')
      throw new Error(`Dropbox get_metadata: ${fileId} is not a file`)
    if (entry.is_downloadable === false && !conversionFor(entry))
      throw new Error('Dropbox file is not downloadable')
    const selected =
      selectedRootId === ROOT || selectedRootId === ''
        ? undefined
        : await this.#folder(selectedRootId, signal)
    const names: string[] = []
    const ids = new Set([entry.id])
    let path = parentPath(entry.path_lower!)
    let parentId = ROOT
    let first = true
    let found = !selected
    // Each step reads the parent of the folder just read: the walk is the loop.
    while (path !== '') {
      // oxlint-disable-next-line no-await-in-loop
      const folder = await this.#folder(path, signal)
      if (folder.path_lower !== path || ids.has(folder.id))
        throw new Error('Dropbox current ancestry is ambiguous or cyclic')
      ids.add(folder.id)
      if (first) {
        parentId = folder.id
        first = false
      }
      if (selected && folder.id === selected.id) {
        found = true
        break
      }
      names.unshift(folder.name)
      path = parentPath(folder.path_lower!)
    }
    if (!found)
      throw new Error('Dropbox file is outside the reviewed HOME selected root')
    const conversion =
      entry.is_downloadable === false ? conversionFor(entry) : undefined
    if (conversion) this.#documents.set(entry.id, conversion)
    const mapped = mapDropboxItem(
      entry,
      names.join('/'),
      parentId,
      this.#converted.size(entry.id)
    )
    logListing(log, sentByDropbox(entry), mapped)
    return mapped as FileResource
  }

  /**
   * Exact length of a Dropbox document, exporting it now if this session has
   * not measured it yet. Review cannot promise the destination a length it has
   * not produced, and Dropbox only reports the placeholder's size in listings.
   */
  async measureFile(fileId: string, signal?: AbortSignal): Promise<ByteSize> {
    await this.#account(true, signal)
    const measured = this.#converted.size(fileId)
    if (measured) return measured as ByteSize
    const conversion =
      this.#documents.get(fileId) ?? (await this.#documentType(fileId, signal))
    if (!conversion)
      throw new Error('Dropbox: this file is not a document to export')
    // The signal is on the export request itself, so an abandoned measurement
    // fails that stream.
    const measuredLength = await this.#converted.measure(
      fileId,
      await this.#exportDocument(fileId, signal)
    )
    return measuredLength as ByteSize
  }

  async #exportDocument(
    fileId: string,
    signal?: AbortSignal
  ): Promise<ReadableStream<Uint8Array>> {
    const arg = JSON.stringify({ path: fileId }).replace(
      /[^ -~]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
    )
    const response = await this.#client.post(
      `${DROPBOX_CONTENT_URL}/files/export`,
      {
        headers: { ...HOME_HEADER, 'Dropbox-API-Arg': arg },
        ...(signal ? { signal } : {})
      }
    )
    if (!response.ok) {
      const body = (await response.text()).slice(0, 2_000)
      if (body.includes('non_exportable'))
        throw new Error(
          'Dropbox will not export this file, and it is not downloadable either. Open it in Dropbox and save a copy.'
        )
      if (body.includes('retry_error'))
        throw new Error(
          'Dropbox is still preparing this export. Try again in a moment.'
        )
      throw new Error(
        `Dropbox couldn't export this document (${response.status}). ${body}`
      )
    }
    if (!response.body) throw new Error('Dropbox export: empty response body')
    return response.body as ReadableStream<Uint8Array>
  }

  /** Asks Dropbox what kind of document this is; remembers it for the session. */
  async #documentType(
    fileId: string,
    signal?: AbortSignal
  ): Promise<DropboxConversion | undefined> {
    const entry = await this.#homeEntry(fileId, signal)
    if (entry['.tag'] !== 'file' || entry.is_downloadable !== false)
      return undefined
    const conversion = conversionFor(entry)
    if (conversion) this.#documents.set(fileId, conversion)
    return conversion
  }

  async readFile(
    fileId: string,
    range?: { start: number; end: number },
    signal?: AbortSignal,
    expected?: ReadFileExpectation
  ): Promise<ReadableStream<Uint8Array>> {
    const measured = this.#converted.bytes(fileId)
    if (measured) return bytesStream(measured, range)
    // Recheck HOME membership before opening bytes, including direct adapter use.
    const known = await this.getMetadata(fileId, '', ROOT, signal)
    if (
      expected?.revision !== undefined &&
      known.revision !== expected.revision
    )
      throw new Error(
        'Dropbox source file changed. Review it again before importing.'
      )
    if (known.converted) return this.#exportDocument(fileId, signal)
    const arg = JSON.stringify({ path: fileId }).replace(
      /[^ -~]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
    )
    // Explicit auth/arg/HOME headers require normal browser CORS preflight. Do
    // not put bearer credentials in the URL or fall back to an unrooted request.
    const response = await this.#client.post(
      `${DROPBOX_CONTENT_URL}/files/download`,
      {
        headers: { ...HOME_HEADER, 'Dropbox-API-Arg': arg },
        ...(signal ? { signal } : {})
      }
    )
    if (!response.ok) {
      const body = (await response.text()).slice(0, 2_000)
      // Dropbox says this file is a document, not stored bytes: export it.
      if (body.includes('unsupported_file'))
        return this.#exportDocument(fileId, signal)
      throw new Error(
        `Dropbox couldn't download the file from your home folder (${response.status}). Reconnect or check permissions.`
      )
    }
    if (!response.body) throw new Error('Dropbox download: empty response body')
    return response.body as ReadableStream<Uint8Array>
  }

  /**
   * The renewal in flight, if any.
   *
   * Every caller refused at once would otherwise refresh with the same refresh token,
   * and Dropbox rotates it: the second redemption invalidates the token the first one
   * received, which turns a working session into a broken one.
   */
  #renewal: Promise<AuthSession> | null = null

  refreshAuth(): Promise<AuthSession> {
    this.#renewal ??= this.#renew().finally(() => {
      this.#renewal = null
    })
    return this.#renewal
  }

  async #renew(): Promise<AuthSession> {
    const original = this.#session
    if (!original?.refreshToken) {
      throw new Error(
        'Your Dropbox access expired or is unavailable. Reconnect Dropbox to continue the saved import.'
      )
    }

    const priorScopes = original.scopes.slice()
    const priorRefresh = original.refreshToken
    const assertCurrent = this.#sessionGuard()
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: priorRefresh,
      client_id: this.#clientId
    })

    const response = await this.#fetchFn(DROPBOX_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    })

    if (!response.ok) {
      throw new Error(
        `Dropbox couldn't renew access (${response.status}). Reconnect and allow read-only access again.`
      )
    }

    const data: unknown = await response.json()
    const session = this.#parseTokenResponse(data)
    if (!Object.prototype.hasOwnProperty.call(data, 'scope'))
      session.scopes = priorScopes
    if (session.refreshToken === undefined) session.refreshToken = priorRefresh
    assertCurrent()
    this.#session = session
    return session
  }

  #parseTokenResponse(data: unknown): AuthSession {
    const text = (v: unknown): v is string =>
      typeof v === 'string' && v.trim() !== ''
    if (!data || typeof data !== 'object')
      throw new Error(
        'Dropbox returned an invalid token response. Reconnect Dropbox.'
      )
    const value = data as Record<string, unknown>
    if (
      !text(value.access_token) ||
      (value.refresh_token !== undefined && !text(value.refresh_token)) ||
      typeof value.token_type !== 'string' ||
      value.token_type.toLowerCase() !== 'bearer' ||
      typeof value.expires_in !== 'number' ||
      !Number.isFinite(value.expires_in) ||
      value.expires_in <= 0
    )
      throw new Error(
        'Dropbox returned invalid token details or expiry. Reconnect Dropbox.'
      )
    const expiresAt = Date.now() + value.expires_in * 1000
    if (!Number.isFinite(expiresAt))
      throw new Error(
        'Dropbox returned an invalid token expiry. Reconnect Dropbox.'
      )
    const scopes = typeof value.scope === 'string' ? value.scope.split(' ') : []
    const validScope = scopes.every((scope) =>
      /^[\x21\x23-\x5B\x5D-\x7E]+$/.test(scope)
    )
    return {
      accessToken: value.access_token,
      expiresAt,
      scopes: validScope ? scopes : [],
      ...(value.refresh_token === undefined
        ? {}
        : { refreshToken: value.refresh_token })
    }
  }

  async #exchangeCode(
    code: string,
    codeVerifier: string
  ): Promise<AuthSession> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      code_verifier: codeVerifier,
      client_id: this.#clientId,
      redirect_uri: this.#redirectUri
    })

    const response = await this.#fetchFn(DROPBOX_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    })

    if (!response.ok) {
      const text = await response.text()
      throw new Error(
        `Dropbox token exchange failed: ${response.status} ${text}`
      )
    }

    const data: unknown = await response.json()
    const session = this.#parseTokenResponse(data)
    // A browser login must never retain a long-lived grant, even if one is sent unexpectedly.
    delete session.refreshToken
    return session
  }

  restoreSession(session: AuthSession): void {
    // Does *not* clear the verified token or the HOME evidence.
    //
    // An instance is bound to the account it observed, so a replaced token is
    // refused. That refusal prevents work reviewed against one account from being
    // relabelled as another. Reconnecting means a new provider.
    this.#session = session
  }
}

export const dropboxPlugin: CloudProviderPlugin = {
  name: DROPBOX.name,
  label: DROPBOX.label,
  signIn: () => ({ kind: SignInKind.Popup }),
  configure: (host) => {
    const clientId = host.variable('VITE_DROPBOX_CLIENT_ID')
    if (!clientId) return { refusal: missingVariable('VITE_DROPBOX_CLIENT_ID') }
    return { config: { clientId, redirectUri: `${host.origin}/` } }
  },
  create(config?: Record<string, unknown>): CloudProvider {
    const clientId = (config?.clientId as string) ?? ''
    const redirectUri = (config?.redirectUri as string) ?? ''
    const fetch = config?.fetch as typeof globalThis.fetch | undefined
    return new DropboxProvider({
      clientId,
      redirectUri,
      ...(fetch ? { fetch } : {})
    })
  }
}
