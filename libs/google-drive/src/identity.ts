/** Load GIS only on sign-in, and retain a failed attempt only until callers observe it. */
let loading: Promise<void> | undefined

export function googleIdentityAvailable() {
  const identity = globalThis as {
    google?: { accounts?: { oauth2?: { initTokenClient?: unknown } } }
  }
  return (
    typeof identity.google?.accounts?.oauth2?.initTokenClient === 'function'
  )
}

export function loadGoogleIdentity(): Promise<void> {
  if (googleIdentityAvailable()) return Promise.resolve()
  if (typeof document === 'undefined')
    return Promise.reject(new Error('Google sign-in requires a browser'))
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    let settled = false
    const failed = () => finish(new Error('Unable to load Google sign-in'))
    const loaded = () =>
      finish(
        googleIdentityAvailable()
          ? undefined
          : new Error('Unable to load Google sign-in')
      )
    const timer = setTimeout(failed, 15000)
    function finish(error?: Error) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      script.removeEventListener('load', loaded)
      script.removeEventListener('error', failed)
      if (error) {
        script.remove()
        reject(error)
      } else resolve()
    }
    script.src = 'https://accounts.google.com/gsi/client'
    script.async = true
    script.addEventListener('load', loaded)
    script.addEventListener('error', failed)
    try {
      document.head.appendChild(script)
    } catch {
      failed()
    }
  }).finally(() => {
    loading = undefined
  })
  return loading
}
