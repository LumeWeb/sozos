import { isSilentSpec } from './spec'

/**
 * Where the spec comes from, in the order that makes sense to a person.
 *
 * A query string is how somebody is asked to reproduce a problem, and it is also
 * the source least likely to survive: a hash router rewrites the fragment, and a
 * gateway may drop the search entirely. So the URL wins while it is there, and
 * what it said is written down for the reload that loses it.
 */
export interface SpecSources {
  /** `location.search`, as the page has it. */
  readonly search?: string
  /** What a previous session left behind, if anything. */
  readonly stored?: string | null
  /** What the build decided when nobody asked for anything. */
  readonly fallback?: string
}

export interface ResolvedSpec {
  readonly spec: string
  readonly source: 'url' | 'storage' | 'fallback'
  /** Whether the source is worth writing down, which only a URL is. */
  readonly remember: boolean
}

/** The one parameter, spelled the way a person would type it. */
export const PARAM = 'log'

/**
 * Where the app keeps the spec it was last asked for.
 *
 * It lives here because the spec is this package's contract: an app that hard-codes
 * its own key would be a second definition of the same thing.
 */
export const STORAGE_KEY = 'sozos:log'

export function resolveSpec(sources: SpecSources = {}): ResolvedSpec {
  const asked = new URLSearchParams(sources.search ?? '').get(PARAM)
  if (asked !== null && asked.trim() !== '') {
    const spec = asked.trim()
    // A spec that only silences is honoured for the visit it was typed on and
    // never written down: a browser that remembered `off` would be a browser that
    // never logs again, which is the opposite of why somebody types it.
    return { spec, source: 'url', remember: !isSilentSpec(spec) }
  }
  const stored = sources.stored?.trim()
  // The same value coming back from storage is ignored rather than believed.
  if (stored && !isSilentSpec(stored))
    return { spec: stored, source: 'storage', remember: false }
  return {
    spec: (sources.fallback ?? '').trim(),
    source: 'fallback',
    remember: false
  }
}
