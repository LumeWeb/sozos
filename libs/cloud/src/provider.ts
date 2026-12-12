import type { PluginConfiguration, PluginHost, SignInRequest } from './sign-in'
import type {
  AuthSession,
  ReadFileExpectation,
  EndpointBinding,
  FileReader,
  FileResource,
  ProviderCapabilities,
  ResourceEntry
} from '@sozos/contracts'

/**
 * A cloud source. The app calls these methods while a person is on the screen;
 * nothing here runs speculatively.
 */
export interface CloudProvider extends FileReader {
  readonly name: string
  readonly capabilities: ProviderCapabilities
  describe(root: string): Promise<EndpointBinding>
  authenticate(signal?: AbortSignal): Promise<AuthSession>
  /**
   * Finishes a sign-in that left this page, on the load that comes back.
   *
   * A drive that signs in by redirecting cannot answer the press that sent it:
   * the tab is gone before there is an answer. What it can do is read the answer
   * off the returning page, which is why this runs before the app draws
   * anything. Null means this load is not a return, and nothing was stored.
   */
  completeSignIn?(): Promise<AuthSession | null>
  /**
   * Re-enters a session this browser already holds, without a popup.
   *
   * The app stores a bearer credential per provider and passes it back here on
   * reload. A provider that cannot start from a bare token leaves this
   * unimplemented, and the app asks for a sign-in instead.
   */
  restoreSession?(session: AuthSession): void
  /**
   * True when the provider caches its own account and renews an expired access
   * token without a prompt, which makes a lapsed stored token worth passing back.
   */
  readonly renewsFromCache?: boolean
  /**
   * Removes what this provider stores in the browser.
   *
   * The app clears its own session store, but a provider with a library-managed
   * cache keeps accounts under its own keys, and leaving those signs the same
   * person back in without a prompt.
   */
  disconnect?(): void
  /** A popup source may need async setup before a fresh gesture can open sign-in. */
  preparePopupAuth?(): void | Promise<void>
  /**
   * Whether this provider may ask a person to sign in again.
   *
   * A running transfer turns it off. A token that lapses mid-copy fails that file
   * with a "reconnect" message, because a sign-in window over a running import
   * interrupts the copy and hangs it when the window never resolves.
   */
  allowInteractiveAuth?(allowed: boolean): void
  /** Account-wide filename search. Results must be root-bound, validated file resources. */
  searchFiles?(query: string, signal?: AbortSignal): AsyncIterable<FileResource>
  listFolder(
    folderId: string,
    relativeDirectory?: string,
    onUnsupported?: (message: string) => void
  ): AsyncIterable<ResourceEntry>
  readFile(
    fileId: string,
    range?: { start: number; end: number },
    signal?: AbortSignal,
    expected?: ReadFileExpectation
  ): Promise<ReadableStream<Uint8Array>>
  getMetadata(
    fileId: string,
    relativeDirectory?: string,
    selectedRootId?: string
  ): Promise<FileResource>
  refreshAuth(): Promise<AuthSession>
}

export interface CloudProviderPlugin {
  name: string
  /**
   * True when this drive's session belongs to the tab that picked it.
   *
   * A drive with no credential has nothing to store and nothing to restore, so the
   * app writes no session and asks for the pick again on a reload. Without this the
   * app would keep a session for a provider that can never re-enter one.
   */
  readonly ephemeral?: boolean
  /** The name a person reads. A drive with two names reads as two services. */
  label: string
  /**
   * How this drive signs in.
   *
   * The app draws what this returns and knows nothing else about the drive: the
   * points on a permission screen, a form's fields and notes, and whether a person
   * types anything at all come from here.
   */
  signIn(host: PluginHost): SignInRequest
  /**
   * The configuration this drive starts from, or the sentence explaining why this
   * build cannot supply it.
   *
   * A drive that takes credentials from a form has nothing to configure and leaves
   * this unimplemented; its refusal comes from its own `create`.
   */
  configure?(host: PluginHost): PluginConfiguration
  /**
   * Builds a provider from configuration the app supplies, such as a client id or
   * an endpoint. The library reads no environment; the values arrive here.
   */
  create(config?: Record<string, unknown>): CloudProvider
}

/**
 * The providers this build knows, keyed by name.
 *
 * A duplicate is a bug: two plugins under one name would make the provider behind a
 * saved session depend on registration order.
 */
export class CloudRegistry {
  #plugins = new Map<string, CloudProviderPlugin>()

  registerPlugin(name: string, plugin: CloudProviderPlugin): void {
    // The key and the plugin's own name must agree: the sign-in reply type is
    // built from one and the lookup from the other.
    if (name !== plugin.name)
      throw new Error(
        `Plugin registered as "${name}" does not match its name "${plugin.name}"`
      )
    if (this.#plugins.has(name))
      throw new Error(`Plugin "${name}" is already registered`)
    this.#plugins.set(name, plugin)
  }

  getPlugin(name: string): CloudProviderPlugin | undefined {
    return this.#plugins.get(name)
  }

  listProviders(): string[] {
    return Array.from(this.#plugins.keys())
  }
}
