import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import {
  applyTheme,
  nextTheme,
  readChoice,
  remember,
  resolveTheme,
  systemTheme,
  THEME_KEY,
  type ResolvedTheme,
  type ThemeChoice
} from '@/lib/theme'

interface ThemeContextValue {
  /** What the palette is showing now, which is what the toggle's icon says. */
  theme: ResolvedTheme
  /** Make a choice, and remember it. */
  setTheme: (choice: ThemeChoice) => void
  /** Flip to the other theme, which is always an explicit choice. */
  toggle: () => void
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined)

/**
 * The theme, in one place.
 *
 * The initial theme is read from the class the pre-paint script in `index.html`
 * already set: one read per page load, and React paints the theme the first frame
 * showed.
 *
 * Two things can change it afterwards, and both are subscriptions: another tab
 * (`storage`), and the machine's preference while nobody has chosen
 * (`matchMedia`).
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [choice, setChoice] = useState<ThemeChoice>(readChoice)
  // The machine's answer, read once and then kept current by its own subscription.
  // Deriving the theme here — rather than setting it from an effect — means the
  // first render already shows what the pre-paint script decided, and no render is
  // spent on the previous theme.
  const [system, setSystem] = useState<ResolvedTheme>(systemTheme)
  const theme = choice === 'system' ? system : resolveTheme(choice)

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      // `key` is null when the other tab cleared storage entirely.
      if (event.key !== null && event.key !== THEME_KEY) return
      setChoice(readChoice())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setSystem(systemTheme())
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  const setTheme = useCallback((next: ThemeChoice) => {
    remember(next)
    setChoice(next)
  }, [])

  const toggle = useCallback(() => {
    setTheme(nextTheme(theme))
  }, [setTheme, theme])

  const value = useMemo(
    () => ({ theme, setTheme, toggle }),
    [theme, setTheme, toggle]
  )

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext)
  if (!value) throw new Error('useTheme must be used within a ThemeProvider')
  return value
}
