import { describe, expect, it } from 'vitest'
import { SignInKind, type CloudProviderPlugin } from '@sozos/cloud'
import { picksFor } from '@/lib/sign-in-kinds'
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
