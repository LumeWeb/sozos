import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { registerAllPlugins } from '@/plugins'
import {
  driveLabel,
  drivesIntro,
  joinNames,
  renewableDrives
} from '@/lib/drive-names'

beforeAll(() => registerAllPlugins())

afterEach(() => vi.unstubAllEnvs())

const ALL = ['google-drive', 'dropbox', 'onedrive', 'nextcloud', 'koofr']

function carryEveryClientId() {
  vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'synthetic-google')
  vi.stubEnv('VITE_DROPBOX_CLIENT_ID', 'synthetic-dropbox')
  vi.stubEnv('VITE_ONEDRIVE_CLIENT_ID', 'synthetic-onedrive')
}

describe('joinNames', () => {
  it('says nothing for an empty list', () => {
    expect(joinNames([])).toBe('')
  })

  it('names one thing without punctuation', () => {
    expect(joinNames(['Nextcloud'])).toBe('Nextcloud')
  })

  it('joins two with "and"', () => {
    expect(joinNames(['Nextcloud', 'Koofr'])).toBe('Nextcloud and Koofr')
  })

  it('joins three with one comma and one "and"', () => {
    expect(joinNames(['A', 'B', 'C'])).toBe('A, B and C')
  })
})

describe('driveLabel', () => {
  it('takes the name from the drive, not a table of names', () => {
    expect(driveLabel('google-drive')).toBe('Google Drive')
    expect(driveLabel('nextcloud')).toBe('Nextcloud')
  })

  it('falls back to the key for a drive this build does not carry', () => {
    expect(driveLabel('unknown-drive')).toBe('unknown-drive')
  })
})

describe('renewableDrives', () => {
  it('lists the drives whose sign-in leaves a session to renew', () => {
    // Google and Dropbox open a window, OneDrive leaves the page: all three come
    // back with a token this tab keeps. Nextcloud and Koofr are typed in, so
    // there is nothing stored for them to renew.
    expect(renewableDrives(ALL)).toEqual([
      'google-drive',
      'dropbox',
      'onedrive'
    ])
  })

  it('leaves out a drive that connects by picking, which stores no session', () => {
    expect(renewableDrives([...ALL, 'local-files'])).toEqual([
      'google-drive',
      'dropbox',
      'onedrive'
    ])
  })
})

describe('drivesIntro', () => {
  it('names every drive the build offers, not the three the design first shipped', () => {
    carryEveryClientId()
    expect(drivesIntro(ALL)).toBe(
      'Choose files from Google Drive, Dropbox, OneDrive, Nextcloud and Koofr.'
    )
  })

  it('leaves out a drive this build cannot start', () => {
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', '')
    vi.stubEnv('VITE_DROPBOX_CLIENT_ID', '')
    vi.stubEnv('VITE_ONEDRIVE_CLIENT_ID', '')
    expect(drivesIntro(ALL)).toBe('Choose files from Nextcloud and Koofr.')
  })

  it('falls back to no names at all when there is nothing to offer', () => {
    expect(drivesIntro([])).toBe('Choose files from your cloud drive.')
  })
})
