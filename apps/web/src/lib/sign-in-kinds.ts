import { SignInKind } from '@sozos/cloud'
import { cloudRegistry } from '@/plugins'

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
