import {
  SignInKind,
  type SignInConsent,
  type SignInRequest
} from '@sozos/cloud'
import { cloudRegistry } from '@/plugins'

/** The answer a connection is made of, before any work starts. */
export enum SignInNeed {
  /** Values typed into a form the drive described. */
  Values = 'values',
  /** A folder on this machine, which is the connection itself. */
  Pick = 'pick',
  /** Nothing: the drive opens its own window or leaves the page. */
  Nothing = 'nothing'
}

/** What a kind asks of a person before its connection can begin. */
export interface KindDeclaration {
  /** The answer the connection is made of, or nothing when the drive starts alone. */
  needs: SignInNeed
  /** Whether a permission screen can precede it, read once per page load. */
  explains: boolean
}

/**
 * The declaration of each kind, with no default.
 *
 * A `Record` over the union is the point: a fifth kind compiles at every call site
 * that names kinds in an `if`, and fails here until somebody says what it asks for.
 */
const KIND: Record<SignInKind, KindDeclaration> = {
  [SignInKind.Prompt]: { needs: SignInNeed.Values, explains: false },
  [SignInKind.Pick]: { needs: SignInNeed.Pick, explains: false },
  [SignInKind.Popup]: { needs: SignInNeed.Nothing, explains: true },
  [SignInKind.Redirect]: { needs: SignInNeed.Nothing, explains: true }
}

export function declarationOf(kind: SignInKind): KindDeclaration {
  return KIND[kind]
}

/** The permission a request carries, for the two kinds that can carry one. */
export function consentOf(request: SignInRequest): SignInConsent | undefined {
  return request.kind === SignInKind.Popup ||
    request.kind === SignInKind.Redirect
    ? request.consent
    : undefined
}

/** Whether a sign-in of this kind leaves a session this tab can restore. */
const KEEPS_SESSION: Record<SignInKind, boolean> = {
  [SignInKind.Popup]: true,
  [SignInKind.Redirect]: true,
  [SignInKind.Prompt]: false,
  [SignInKind.Pick]: false
}

export function keepsSession(kind: SignInKind, ephemeral = false): boolean {
  return KEEPS_SESSION[kind] && !ephemeral
}

/**
 * Whether a drive connects by picking a folder, which is what a resume of it asks
 * for.
 *
 * The answer is the drive's own declaration, not a table of drives: a resume repeats
 * the connection the drive asked for, so it has to be the drive that says what that
 * was. `ephemeral` is a different question — a drive with a form keeps nothing
 * between reloads and still has no folder to pick.
 */
export function picksFor(adapter: string | null | undefined): boolean {
  if (!adapter) return false
  const plugin = cloudRegistry.getPlugin(adapter)
  if (!plugin) return false
  try {
    return (
      plugin.signIn({ origin: '', variable: () => undefined }).kind ===
      SignInKind.Pick
    )
  } catch {
    // A drive that cannot declare its sign-in cannot be asked for a folder either.
    return false
  }
}
