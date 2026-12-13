import { keepsSession } from '@/lib/sign-in-kinds'
import { cloudRegistry } from '@/plugins'
import { buildHost } from './build-host'
import { refusalFor } from './build-provider'

/** `A`, `A and B`, `A, B and C`: one spelling of a list, so two screens agree. */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names.slice(0, 1).join('')
  return `${names.slice(0, -1).join(', ')} and ${names.slice(-1).join('')}`
}

/**
 * A drive's name for people, or its key when this build does not carry it.
 *
 * The name comes from the drive's own declaration, read through the registry: one drive under two names
 * reads as two services, and a resume of a build's plan has to name a drive that is no
 * longer registered at all.
 */
export function driveLabel(name: string): string {
  return cloudRegistry.getPlugin(name)?.label ?? name
}

/**
 * The drives that sign in from the build rather than from a form.
 *
 * A window or a redirect both end with a session this tab keeps, so both can be
 * asked to renew it on the next load. A drive whose credentials a person types
 * has nothing stored to renew, and is left out.
 */
export function renewableDrives(
  keys: string[] = cloudRegistry.listProviders()
): string[] {
  return keys.filter((key) => {
    const plugin = cloudRegistry.getPlugin(key)
    if (!plugin) return false
    const { kind } = plugin.signIn(buildHost(window.location.origin))
    return keepsSession(kind, plugin.ephemeral)
  })
}

/**
 * The sentence that introduces the drives, built from the registry.
 *
 * Drives are plugins: a sentence that names three of them goes stale as soon as a
 * fourth arrives, and this app already offers five. It is filtered by what this build
 * can start, because a screen that offers a drive this build cannot start hands the
 * person a refusal at the next step.
 *
 * Keys are passed in so the sentence can be read without the app: the registry
 * is the default, not the only way.
 */
export function drivesIntro(
  keys: string[] = cloudRegistry.listProviders()
): string {
  const host = buildHost(window.location.origin)
  const offered = keys
    .filter((key) => {
      const plugin = cloudRegistry.getPlugin(key)
      return plugin ? refusalFor(plugin, host) === null : false
    })
    .map(driveLabel)
  return `Choose files from ${offered.length ? joinNames(offered) : 'your cloud drive'}.`
}
