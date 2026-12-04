import * as React from 'react'
import { Input as InputPrimitive } from '@base-ui/react/input'

import { FOCUS_RING_CLASS } from '@/components/ui/focus-ring'
import { cn } from '@/lib/utils'

/**
 * The one text field: a drive's server address, a Nextcloud user ID, an app
 * password, recovery words.
 *
 * It arrives with its first call site. Everything it controls (the border colour
 * under `aria-invalid`, the disabled cursor, the file-button reset) is defined
 * here, so no caller re-states it and a second field cannot look like a second
 * system.
 */
const input =
  'h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm transition-colors file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive dark:bg-input/30 dark:disabled:bg-input/80'

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(input, FOCUS_RING_CLASS, className)}
      {...props}
    />
  )
}

export { Input }
