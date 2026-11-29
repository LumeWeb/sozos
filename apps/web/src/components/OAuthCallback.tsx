import { useEffect, useRef, useState } from 'react'
import { OAuthCallbackResult, relayOAuthCallback } from '@sozos/cloud'
import { cloudRegistry } from '@/plugins'

const messages: Record<OAuthCallbackResult, string> = {
  [OAuthCallbackResult.Returned]:
    'Reply sent. Return to the original tab to finish sign-in. This window should close automatically.',
  [OAuthCallbackResult.Invalid]:
    'This sign-in response is invalid. Close this window, then connect again from the original tab.',
  [OAuthCallbackResult.MissingOpener]:
    'The original tab is unavailable. Close this window and connect again from Sozos.'
}
export function OAuthCallback({ provider }: { provider: string | null }) {
  const sent = useRef(false)
  const [result, setResult] = useState<OAuthCallbackResult>()
  useEffect(() => {
    if (sent.current) return
    sent.current = true
    // The callback window is part of this build, so it knows which plugins can
    // finish a sign-in; the library does not hold that list.
    const outcome = relayOAuthCallback(
      provider,
      (name) => cloudRegistry.getPlugin(name) !== undefined
    )
    setResult(outcome)
    // The popup can close itself after replying without crossing a COOP boundary.
    if (outcome === OAuthCallbackResult.Returned) window.close()
  }, [provider])
  return (
    <main className="mx-auto max-w-xl space-y-4 p-8">
      <h1 className="text-2xl font-semibold">Sign-in callback</h1>
      <p role="status">
        {result ? messages[result] : 'Returning to the original tab...'}
      </p>
    </main>
  )
}
