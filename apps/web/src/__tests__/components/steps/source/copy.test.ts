import { describe, expect, it } from 'vitest'
import {
  driveHint,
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
