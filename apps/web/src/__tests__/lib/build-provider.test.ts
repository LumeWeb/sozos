import { describe, expect, it, vi } from 'vitest'
import {
  SignInKind,
  type CloudProvider,
  type CloudProviderPlugin
} from '@sozos/cloud'
import { buildProvider, refusalFor } from '@/lib/build-provider'
import { buildHost } from '@/lib/build-host'
import { dropboxPlugin } from '@sozos/dropbox'
import { gdrivePlugin } from '@sozos/google-drive'
import { koofrPlugin } from '@sozos/koofr'
import { onedrivePlugin } from '@sozos/onedrive'

const origin = 'https://sozos.example.test'

function host(values: Record<string, string> = {}) {
  return {
    origin,
    variable: (name: string) => values[name]
  }
}

function plugin(
  label: string,
  create: CloudProviderPlugin['create'],
  configure?: CloudProviderPlugin['configure']
): CloudProviderPlugin {
  return {
    name: label.toLowerCase(),
    label,
    signIn: () => ({ kind: SignInKind.Popup }),
    ...(configure ? { configure } : {}),
    create
  }
}

const thrower = (message: string) => () => {
  throw new Error(message)
}

describe('buildProvider', () => {
  it('reports a drive the build cannot configure rather than throwing the way the plugin does', () => {
    const built = buildProvider(
      plugin(
        'Google Drive',
        thrower('gdrivePlugin requires a clientId in config'),
        () => ({ refusal: 'This build has no client id.' })
      ),
      { host: host() }
    )
    expect(built).toEqual({
      ok: false,
      problem: {
        name: 'google drive',
        label: 'Google Drive',
        headline: 'Google Drive isn’t available in this build',
        detail: 'This build has no client id.'
      }
    })
  })

  it('never asks the plugin to create a provider the build cannot configure', () => {
    const create = vi.fn()
    buildProvider(
      plugin('Google Drive', create, () => ({ refusal: 'no client id' })),
      { host: host() }
    )
    expect(create).not.toHaveBeenCalled()
  })

  it('passes form credentials straight through', () => {
    const create = vi.fn(() => ({ name: 'koofr' }) as CloudProvider)
    const credentials = { email: 'alice@example.test', appPassword: 'app-pass' }
    const built = buildProvider(plugin('Koofr', create), {
      host: host(),
      credentials
    })
    expect(built.ok).toBe(true)
    expect(create).toHaveBeenCalledWith(credentials)
  })

  it('turns any other refusal from the provider into the same shape, in the provider’s own words', () => {
    const built = buildProvider(
      plugin('Dropbox', thrower('Dropbox requires a clientId and redirectUri')),
      { host: host() }
    )
    expect(built).toEqual({
      ok: false,
      problem: {
        name: 'dropbox',
        label: 'Dropbox',
        headline: 'Dropbox couldn’t start',
        detail: 'Dropbox requires a clientId and redirectUri'
      }
    })
  })

  it('reports a refusal that is not an Error without inventing a message for it', () => {
    const built = buildProvider(
      plugin('Dropbox', () => {
        throw 'not an error'
      }),
      { host: host() }
    )
    expect(built).toEqual({
      ok: false,
      problem: {
        name: 'dropbox',
        label: 'Dropbox',
        headline: 'Dropbox couldn’t start',
        detail: 'The provider refused to start without saying why.'
      }
    })
  })
})

describe('the drives this build carries', () => {
  it('starts a popup drive from the build variable the drive named', () => {
    const built = buildProvider(gdrivePlugin, {
      host: buildHostAt({ VITE_GOOGLE_CLIENT_ID: 'synthetic-client' })
    })
    expect(built.ok).toBe(true)
  })

  it('names the variable a drive is missing, in the drive’s own refusal', () => {
    const refusal = refusalFor(gdrivePlugin, host({}))
    expect(refusal?.detail).toBe(
      'This build was made without VITE_GOOGLE_CLIENT_ID, so there is no app to sign in to.'
    )
    expect(refusalFor(gdrivePlugin, host({ VITE_GOOGLE_CLIENT_ID: 'x' }))).toBe(
      null
    )
  })

  it('returns both browser drives to this app, which reads the answer', () => {
    const oneDrive = onedrivePlugin.configure?.({
      ...host({ VITE_ONEDRIVE_CLIENT_ID: 'synthetic-client' }),
      origin
    })
    // OneDrive's own answers are read by the app, but its silent renewal runs in
    // MSAL's hidden frame, and only the bridge page is served frameable.
    expect(oneDrive && 'config' in oneDrive ? oneDrive.config : null).toEqual({
      clientId: 'synthetic-client',
      redirectUri: `${origin}/redirect.html`
    })
    const dropbox = dropboxPlugin.configure?.(
      buildHostAt({ VITE_DROPBOX_CLIENT_ID: 'synthetic-client' })
    )
    expect(dropbox && 'config' in dropbox ? dropbox.config : null).toEqual({
      clientId: 'synthetic-client',
      redirectUri: `${origin}/`
    })
  })

  it('gives a form drive no build configuration to be missing', () => {
    expect(koofrPlugin.configure).toBeUndefined()
    expect(refusalFor(koofrPlugin, host())).toBe(null)
  })
})

function buildHostAt(values: Record<string, string>) {
  return { ...buildHost(origin), variable: (name: string) => values[name] }
}
