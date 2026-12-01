import { STORAGE_KEY } from './enable'

/**
 * The one place this package touches a browser's storage.
 *
 * `localStorage` and not the store the transfer records live in, for two reasons
 * that both come from when the value is needed: the spec has to be applied before
 * anything is mounted, and every storage driver above `localStorage` answers with a
 * promise, so a debugging flag would push the whole boot behind an `await`; and the
 * spec is not a record — it belongs next to the person, not next to a job.
 *
 * A browser that refuses storage is normal (private mode, a `SecurityError` for the
 * origin), so every failure here is the same answer: no remembered spec, log anyway.
 */
export function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function storedSpec(
  storage: Storage | null = browserStorage()
): string | null {
  try {
    return storage?.getItem(STORAGE_KEY) ?? null
  } catch {
    return null
  }
}

export function rememberSpec(
  spec: string,
  storage: Storage | null = browserStorage()
): void {
  try {
    storage?.setItem(STORAGE_KEY, spec)
  } catch {
    /* a browser with no storage keeps the spec for this page only */
  }
}
