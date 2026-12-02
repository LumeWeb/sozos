/**
 * The sentence a person reads when they stop a sign-in.
 *
 * One wording for every drive: the cancel belongs to the screen, not to the
 * library that was mid-window when the click landed.
 */
export const SIGN_IN_CANCELLED = 'Sign-in cancelled'

/**
 * Waits for a sign-in, unless the person cancels it first.
 *
 * Unlike `openOAuthPopup`, a drive that hands its window to a vendor library
 * cannot close that window itself — the library owns the handle and, under COOP,
 * the page cannot even read it. What this build controls is the wait: the drive
 * stops listening, says the same sentence every other drive says, and the
 * library's own attempt is left to finish into nothing.
 */
export function untilAborted<T>(
  work: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) return work
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = (act: () => void) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', cancelled)
      act()
    }
    const cancelled = () => finish(() => reject(new Error(SIGN_IN_CANCELLED)))
    // Attached before the listener, so a promise that rejects after the cancel has
    // a handler of its own and never surfaces as an unhandled rejection.
    work.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error))
    )
    if (signal.aborted) {
      cancelled()
      return
    }
    signal.addEventListener('abort', cancelled, { once: true })
  })
}
