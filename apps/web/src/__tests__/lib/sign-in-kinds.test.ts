import { describe, expect, it } from 'vitest'
import { SignInKind, type CloudProviderPlugin } from '@sozos/cloud'
import {
  consentOf,
  declarationOf,
  keepsSession,
  picksFor,
  SignInNeed
} from '@/lib/sign-in-kinds'
import { cloudRegistry, registerAllPlugins } from '@/plugins'

registerAllPlugins()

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

describe('what a kind answers before any work starts', () => {
  it('has an answer for every kind the drive union can carry', () => {
    // A new kind compiles everywhere else; only this makes somebody decide what it
    // asks for before a connection begins.
    for (const kind of Object.values(SignInKind)) {
      expect(Object.values(SignInNeed)).toContain(declarationOf(kind).needs)
      expect(typeof declarationOf(kind).explains).toBe('boolean')
      expect(typeof keepsSession(kind)).toBe('boolean')
    }
  })

  it('asks a form for values and a folder for a pick, and asks a window for nothing', () => {
    expect(declarationOf(SignInKind.Prompt).needs).toBe(SignInNeed.Values)
    expect(declarationOf(SignInKind.Pick).needs).toBe(SignInNeed.Pick)
    expect(declarationOf(SignInKind.Popup).needs).toBe(SignInNeed.Nothing)
    expect(declarationOf(SignInKind.Redirect).needs).toBe(SignInNeed.Nothing)
  })

  it('explains itself first only where the drive can write a permission', () => {
    expect(declarationOf(SignInKind.Popup).explains).toBe(true)
    expect(declarationOf(SignInKind.Redirect).explains).toBe(true)
    expect(declarationOf(SignInKind.Prompt).explains).toBe(false)
    expect(declarationOf(SignInKind.Pick).explains).toBe(false)
  })

  it('reads a permission from the kinds that carry one, and nothing from the rest', () => {
    const consent = {
      title: 'T',
      description: 'D',
      points: [],
      submitLabel: 'Continue'
    }
    expect(consentOf({ kind: SignInKind.Popup, consent })).toBe(consent)
    expect(consentOf({ kind: SignInKind.Redirect, consent })).toBe(consent)
    expect(consentOf({ kind: SignInKind.Popup })).toBeUndefined()
    expect(
      consentOf({
        kind: SignInKind.Pick,
        pick: {
          targets: 'files',
          multiple: false,
          label: 'Choose',
          description: 'D'
        }
      })
    ).toBeUndefined()
  })

  it('keeps a session for the two kinds that come back with a token', () => {
    expect(keepsSession(SignInKind.Popup)).toBe(true)
    expect(keepsSession(SignInKind.Redirect)).toBe(true)
    expect(keepsSession(SignInKind.Prompt)).toBe(false)
    expect(keepsSession(SignInKind.Pick)).toBe(false)
  })

  it('keeps nothing for a drive that says it is ephemeral, whatever its kind', () => {
    expect(keepsSession(SignInKind.Popup, true)).toBe(false)
  })
})
