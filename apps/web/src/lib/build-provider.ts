import { messageOf } from '@sozos/contracts'
import type {
  CloudProvider,
  CloudProviderPlugin,
  PluginHost
} from '@sozos/cloud'

/**
 * A drive this build cannot start, in the words a screen will show. The shape is
 * the same whether the build is missing a variable or the provider refused: a
 * person meets one treatment whatever the cause.
 */
export interface ProviderProblem {
  /** The adapter key, which is what the rest of the app calls the drive. */
  name: string
  /** The name people read, which the drive owns. */
  label: string
  headline: string
  detail: string
}

/** Either the provider or the reason there is none. */
export type ProviderBuild =
  | { ok: true; provider: CloudProvider }
  | { ok: false; problem: ProviderProblem }

export interface BuildProviderOptions {
  /** What this build can tell a drive about itself. */
  host: PluginHost
  /** The values a person typed into the drive's own form. */
  credentials?: Record<string, unknown>
}

const SILENT_REFUSAL = 'The provider refused to start without saying why.'

function problemFor(
  plugin: CloudProviderPlugin,
  headline: string,
  detail: string
): ProviderProblem {
  return {
    name: plugin.name,
    label: plugin.label,
    headline: `${plugin.label} ${headline}`,
    detail
  }
}

/**
 * The refusal a build owes a drive it cannot start, or null when it can.
 *
 * Read before anything is opened, so a sign-in that cannot happen never asks
 * someone to read an explanation of it, and a plugin that would throw is never
 * asked to try.
 */
export function refusalFor(
  plugin: CloudProviderPlugin,
  host: PluginHost
): ProviderProblem | null {
  const configuration = plugin.configure?.(host)
  if (configuration && 'refusal' in configuration)
    return problemFor(
      plugin,
      'isn’t available in this build',
      configuration.refusal
    )
  return null
}

/**
 * Turn a plugin into a provider, or into the reason this build cannot.
 *
 * The plugin contract throws on bad or missing configuration, which is right for
 * a library and wrong for a screen: a throw inside a React effect unmounts the
 * tree and leaves a blank page. Everything a build can get wrong is caught here,
 * once, so no call site has to remember to.
 */
export function buildProvider(
  plugin: CloudProviderPlugin,
  options: BuildProviderOptions
): ProviderBuild {
  try {
    // A drive with a form is configured by the person: their values are the
    // configuration, and the drive's own `create` refuses the incomplete ones.
    if (options.credentials)
      return { ok: true, provider: plugin.create(options.credentials) }
    const configuration = plugin.configure?.(options.host)
    if (configuration && 'refusal' in configuration)
      return {
        ok: false,
        problem: problemFor(
          plugin,
          'isn’t available in this build',
          configuration.refusal
        )
      }
    return {
      ok: true,
      provider: plugin.create(
        configuration && 'config' in configuration
          ? configuration.config
          : undefined
      )
    }
  } catch (cause) {
    return {
      ok: false,
      problem: problemFor(
        plugin,
        'couldn’t start',
        messageOf(cause, SILENT_REFUSAL)
      )
    }
  }
}
