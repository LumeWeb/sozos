/**
 * The theme is three separate facts, and this module keeps them apart:
 *
 * - the **choice** (`light`, `dark`, or `system`) is what the person made;
 * - the **resolved theme** is what that means right now;
 * - the **class** on `<html>` is the only thing the palette reads.
 *
 * The decision is made in `theme-init.js`, which the app imports here and
 * which `vite-theme-init.ts` inlines into `<head>` for the first paint. One
 * function answers both questions, so the first frame and the first click can
 * never disagree.
 */
import './theme-init.js'

export type ThemeChoice = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

export const THEME_KEY = globalThis.SozosTheme.key

export function nextTheme(theme: ResolvedTheme): ResolvedTheme {
  return theme === 'dark' ? 'light' : 'dark'
}

/** The choice this browser remembers, or `system` when storage is unavailable. */
export function readChoice(): ThemeChoice {
  const stored = globalThis.SozosTheme.readStored()
  return stored === 'light' || stored === 'dark' ? stored : 'system'
}

/** Keep the choice for the next load. A storage refusal is tolerated. */
export function remember(choice: ThemeChoice): void {
  globalThis.SozosTheme.store(choice)
}

export function resolveTheme(choice: ThemeChoice): ResolvedTheme {
  return globalThis.SozosTheme.decide(
    choice === 'system' ? null : choice,
    globalThis.SozosTheme.prefersDark()
  )
}

/** The machine's answer, and light when the machine cannot answer. */
export function systemTheme(): ResolvedTheme {
  return globalThis.SozosTheme.decide(null, globalThis.SozosTheme.prefersDark())
}

/** The class is the interface: `.dark` in `index.css`, and `dark:` utilities. */
export function applyTheme(theme: ResolvedTheme): void {
  globalThis.SozosTheme.apply(theme)
}

/** What the pre-paint script already decided, so React cannot disagree with it. */
export function themeInDocument(): ResolvedTheme {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light'
}
