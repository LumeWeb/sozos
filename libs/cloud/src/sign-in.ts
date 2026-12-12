/**
 * What a cloud drive needs before it can start, declared by the drive.
 *
 * The drive names the fields its account needs, what its server must allow, what a
 * permission screen asks, and which build variable holds its client id. The app
 * draws a form from that declaration and names no provider.
 */

/** How a drive signs in. */
export enum SignInKind {
  /** The drive opens its own window; this app supplies the build configuration. */
  Popup = 'popup',
  /**
   * The drive leaves this page and comes back to it, so the answer arrives on
   * the next load rather than the press that started it.
   */
  Redirect = 'redirect',
  /** The drive needs values typed into a form this app draws. */
  Prompt = 'prompt',
  /**
   * The drive has no account: it connects to something this machine holds, which
   * the person points at. Nothing is stored and nothing is restored, because the
   * pointed-at thing belongs to the tab.
   */
  Pick = 'pick'
}

/** What an input accepts, which is also the `type` the browser validates. */
export enum SignInFieldKind {
  Text = 'text',
  Url = 'url',
  Email = 'email',
  Password = 'password'
}

/** One value a drive needs from a person before it can start. */
export interface SignInField {
  /** The key in the object the plugin's `create(config)` receives. */
  name: string
  label: string
  kind: SignInFieldKind
  /** What the browser may remember it as. */
  autoComplete?: string
  placeholder?: string
}

/** What the app asks when a drive keeps its credentials in its own service. */
export interface SignInPrompt {
  title: string
  /** One or two sentences: what this asks for, and what it leaves alone. */
  description: string
  /** Sentences under the fields, about this server and what is stored. */
  notes?: readonly string[]
  fields: readonly SignInField[]
  submitLabel: string
}

/** One thing a permission screen will ask, explained before it is shown. */
export interface SignInPoint {
  /** The heading: what the ask is about. */
  term: string
  /** Why it is that wide, or where the data goes. */
  detail: string
}

/**
 * The words for a permission screen a person has not seen.
 *
 * The provider's own screen carries no explanation, so this dialog describes the
 * permission before the window opens.
 */
export interface SignInConsent {
  title: string
  description: string
  points: readonly SignInPoint[]
  submitLabel: string
}

/**
 * What a person points at, for a drive that connects by picking rather than
 * signing in.
 *
 * The app draws the control from this declaration, so it names no provider: a
 * folder on this machine and a folder in a cloud service arrive the same way.
 */
export interface PickRequest {
  /** What the control accepts. A pick of `both` offers two controls. */
  targets: 'files' | 'folders' | 'both'
  /** Whether more than one thing may be picked at once. */
  multiple: boolean
  /** The `accept` value an input takes, for a pick narrowed to a file type. */
  accept?: string
  /** The words on the button. */
  label: string
  /** One sentence about what happens to what is picked. */
  description: string
}

/** The one thing a drive's sign-in can be. */
export type SignInRequest =
  | { kind: SignInKind.Popup; consent?: SignInConsent }
  | { kind: SignInKind.Redirect; consent?: SignInConsent }
  | { kind: SignInKind.Prompt; prompt: SignInPrompt }
  | { kind: SignInKind.Pick; pick: PickRequest }

/**
 * What the app tells a drive about the build it runs in.
 *
 * A drive reads build variables and builds a redirect URI from the origin. The
 * values belong to the app, and a library reaches them through this interface
 * instead of reading the environment.
 */
export interface PluginHost {
  /** This app's own origin, which a redirect URI is built from. */
  origin: string
  /** A build variable's value, trimmed. Undefined when the build has none. */
  variable(name: string): string | undefined
}

/** Either the configuration a drive starts from, or why this build cannot. */
export type PluginConfiguration =
  { config: Record<string, unknown> } | { refusal: string }

/** The refusal for a drive whose client id the build did not supply. */
export function missingVariable(variable: string): string {
  return `This build was made without ${variable}, so there is no app to sign in to.`
}
