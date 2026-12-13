import { describe, expect, it } from 'vitest'
import {
  driveHint,
  sourceLead,
  sourceTitle
} from '@/components/steps/source/copy'
import { picksFor } from '@/components/steps/source/SourceCardShell'
import { cloudRegistry, registerAllPlugins } from '@/plugins'
import { SignInKind, type CloudProviderPlugin } from '@sozos/cloud'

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
describe('which drives a resume asks for a folder', () => {
  it('reads the drive this build knows, by its adapter key', () => {
    expect(picksFor('local-files')).toBe(true)
    expect(picksFor('dropbox')).toBe(false)
    expect(picksFor(null)).toBe(false)
    expect(picksFor('no-such-drive')).toBe(false)
  })

  it('asks by how the drive connects, not by whether its session is kept', () => {
    // A drive with a form keeps nothing between reloads and still has no folder to
    // pick, so the two answers are not the same question.
    const typed: CloudProviderPlugin = {
      name: 'ephemeral-form',
      label: 'Typed',
      ephemeral: true,
      signIn: () => ({
        kind: SignInKind.Prompt,
        prompt: {
          title: 'Server',
          description: 'Where it lives.',
          fields: [],
          submitLabel: 'Connect'
        }
      }),
      create: () => {
        throw new Error('not built here')
      }
    }
    cloudRegistry.registerPlugin(typed.name, typed)
    expect(picksFor('ephemeral-form')).toBe(false)
  })
})
