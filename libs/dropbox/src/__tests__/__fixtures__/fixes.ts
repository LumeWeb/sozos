/**
 * Setup shared by the Dropbox regression suites.
 *
 * These are the account, the token and the provider every case starts from. Four
 * suites using four copies would drift into four different accounts, and a suite
 * that describes a different account stops describing the app.
 */
import { DropboxProvider } from '../..'

export const scopes = [
  'files.metadata.read',
  'files.content.read',
  'account_info.read'
]

export const account = {
  disabled: false,
  account_id: 'dbid:controlled',
  root_info: {
    '.tag': 'user',
    home_namespace_id: 'home',
    root_namespace_id: 'home'
  }
}

export const token = {
  access_token: 'opaque',
  token_type: 'bearer',
  expires_in: 3600,
  scope: scopes.join(' ')
}

export const session = {
  accessToken: 'A',
  refreshToken: 'refresh-A',
  scopes,
  expiresAt: 1000
}

/** A provider holding session A, with `fetch` standing in for the network. */
export function provider(fetch: typeof globalThis.fetch) {
  const p = new DropboxProvider({
    clientId: 'test',
    redirectUri: 'https://example.invalid/callback/dropbox',
    fetch
  })
  p.restoreSession({ ...session, scopes: [...scopes] })
  return p
}

export function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

/** The smallest shape Dropbox returns for a plain file. */
export const rawFile = {
  '.tag': 'file',
  id: 'id:file',
  name: 'safe.bin',
  path_display: '/safe.bin',
  path_lower: '/safe.bin',
  size: 1,
  server_modified: '2020-01-01T00:00:00Z',
  rev: 'raw'
} as const
