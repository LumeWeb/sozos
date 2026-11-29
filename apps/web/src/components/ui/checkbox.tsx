import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox'
import { CheckIcon } from 'lucide-react'

import { cn } from '@/lib/utils'

/**
 * A single acknowledgement: "I saved these recovery words". A list's rows are their
 * own control, so this box needs no list role, and it has no icon slot, because the
 * only thing this app checks is a confirmation.
 *
 * The checked colours are the element's own `data-checked` state, so the palette
 * stays in the theme.
 */
const checkbox =
  'peer relative flex size-4 shrink-0 items-center justify-center rounded-xs border border-input transition-colors outline-none after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:aria-checked:border-primary dark:bg-input/30 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground'

/**
 * A box in a file panel: a choice must look turnable-on, and a row that is out
 * of reach must look out of reach. Both are the element's own states:
 * unchecked, disabled, declared here where the call site reads
 * them.
 */
const panelBox =
  '[&[data-unchecked]:not([data-disabled])]:border-2 [&[data-unchecked]:not([data-disabled])]:border-brand [&[data-unchecked]:not([data-disabled])]:bg-panel [&[data-disabled]]:border-dashed [&[data-disabled]]:border-line-strong [&[data-disabled]]:bg-panel-sunken [&[data-disabled]]:opacity-45'

function Checkbox({
  className,
  panel,
  ...props
}: CheckboxPrimitive.Root.Props & {
  /** In a file panel, the box states whether its row can be carried. */
  panel?: boolean
}) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(checkbox, panel && panelBox, className)}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current transition-none [&>svg]:size-3.5"
      >
        <CheckIcon />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
