import type { PluginHost } from '@sozos/cloud'

/**
 * What this build can tell a drive about itself.
 *
 * A drive reads a build variable and builds a redirect URI from the origin; the
 * deployment decides what that variable holds. Handing it this keeps the environment
 * in the app, where the build reads it.
 */
export function buildHost(origin: string): PluginHost {
  return {
    origin,
    variable(variable) {
      const carried = import.meta.env[variable] as string | undefined
      const trimmed = carried?.trim()
      return trimmed ? trimmed : undefined
    }
  }
}
