/**
 * Whether this browser wants image previews.
 *
 * Previews are extra objects in the destination, so the default is off:
 * a destination that cannot use them pays a block for nothing, and the Sia app
 * already makes its own thumbnails. The choice is remembered because a person
 * who wanted them wants them next time, and only an explicit choice turns it on.
 */
const KEY = 'sozos.image-previews'

export function previewsEnabled(
  storage: Storage | undefined = safeStorage()
): boolean {
  try {
    return storage?.getItem(KEY) === 'on'
  } catch {
    return false
  }
}

export function setPreviewsEnabled(
  enabled: boolean,
  storage: Storage | undefined = safeStorage()
): void {
  try {
    if (enabled) storage?.setItem(KEY, 'on')
    else storage?.removeItem(KEY)
  } catch {
    // A blocked storage costs the preference, not the import.
  }
}

function safeStorage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined
  } catch {
    return undefined
  }
}
