import { Moon, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTheme } from '@/context/ThemeProvider'
import { nextTheme } from '@/lib/theme'

export function ThemeToggle() {
  const { theme, toggle } = useTheme()
  const next = nextTheme(theme)
  return (
    <Button
      aria-label={`Switch to ${next} theme`}
      className="text-ink-medium hover:text-ink-strong"
      data-slot="theme-toggle"
      onClick={toggle}
      size="icon"
      title={`Switch to ${next} theme`}
      variant="ghost"
    >
      {/* Both icons are drawn and the palette turns one of them away, which is
          the pair shadcn ships: the control shows the theme you are in, not the
          one it would switch you to. */}
      <Sun
        aria-hidden="true"
        className="h-4 w-4 rotate-0 scale-100 transition-transform dark:-rotate-90 dark:scale-0"
      />
      <Moon
        aria-hidden="true"
        className="absolute h-4 w-4 rotate-90 scale-0 transition-transform dark:rotate-0 dark:scale-100"
      />
    </Button>
  )
}
