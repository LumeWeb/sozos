import { describe, expect, it } from 'vitest'
import {
  driveHint,
  PRIVACY_NOTE,
  RELOAD_NOTE,
  RESUME_NOTE,
  savedImportOffer,
  sourceLead,
  sourceTitle
} from '@/components/steps/source/copy'
import { registerAllPlugins } from '@/plugins'

registerAllPlugins()

describe('what a saved import asks for', () => {
  it('asks a signed-in drive for the same account', () => {
    const input = {
      connectedName: null,
      isResuming: true,
      resumeAdapter: 'dropbox',
      resumePicks: false
    }
    expect(sourceTitle(input)).toBe('Connect Dropbox to review.')
    expect(sourceLead(input)).toMatch(/same account as before/)
  })

  it('asks a folder on this computer for the folder, not an account', () => {
    const input = {
      connectedName: null,
      isResuming: true,
      resumeAdapter: 'local-files',
      resumePicks: true
    }
    expect(sourceTitle(input)).toBe('Choose the same folder again to review.')
    expect(sourceLead(input)).toMatch(/same folder as before/)
    expect(sourceLead(input)).not.toMatch(/account/)
  })

  it('names the folder a resume is waiting for, in the drive row', () => {
    expect(
      driveHint({
        connected: false,
        isResuming: true,
        needsReconnect: false,
        hasConnectedDrive: false,
        picks: true
      })
    ).toBe('Choose the folder you used before.')
  })
})

describe('the sentences the frame says in every state', () => {
  it('offers a saved import and its two answers', () => {
    expect(savedImportOffer(false)).toEqual({
      message:
        'You have a saved import. Reconnect the same accounts to see which files still need attention.',
      review: 'Review saved import',
      hide: 'Hide reminder'
    })
  })

  it('asks a saved import of a picked folder for the folder, not an account', () => {
    expect(savedImportOffer(true).message).toBe(
      'You have a saved import. Choose the same folder to see which files still need attention.'
    )
  })

  it('says what leaving a resume costs, and that it costs nothing', () => {
    expect(RESUME_NOTE.message).toMatch(/still be here when you return/)
    expect(RESUME_NOTE.action).toBe('Back to start')
  })

  it('states where the work happens, and how long a drive stays connected', () => {
    expect(PRIVACY_NOTE.run).toMatch(/No Sozos server handles/)
    expect(PRIVACY_NOTE.import).toMatch(/encrypted on your device/)
    expect(RELOAD_NOTE).toMatch(/asks again once you close the tab/)
  })
})
