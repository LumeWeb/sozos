/**
 * The typing for `theme-init.js`, which is plain JavaScript on purpose: the same
 * text has to be valid as a classic inline script and as a module the app
 * imports, and a type annotation is neither.
 */
export type ThemeChoiceName = 'light' | 'dark' | 'system'
export type ResolvedThemeName = 'light' | 'dark'

export interface SozosThemeApi {
  readonly key: string
  decide(stored: string | null, prefersDark: boolean): ResolvedThemeName
  readStored(): string | null
  store(choice: ThemeChoiceName): void
  prefersDark(): boolean
  apply(theme: ResolvedThemeName): void
}

declare global {
  // eslint-disable-next-line no-var
  var SozosTheme: SozosThemeApi
}

export {}
