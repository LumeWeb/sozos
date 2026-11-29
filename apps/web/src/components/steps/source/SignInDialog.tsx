import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'

/**
 * A sign-in question, drawn over the card it belongs to.
 *
 * The dialog is the shell: title, description and a way out. Each sign-in fills
 * the body with its own fields and its own footer, because the two credential
 * forms put their submit button inside the form and Google's consent does not.
 */
export function SignInDialog({
  open,
  onClose,
  title,
  description,
  children
}: {
  open: boolean
  onClose: () => void
  title: string
  description: string
  children: ReactNode
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  )
}

/** The way out of a sign-in question, beside whatever answers it. */
export function SignInCancel({ onClick }: { onClick: () => void }) {
  return (
    <Button type="button" variant="soft" size="app" onClick={onClick}>
      Cancel
    </Button>
  )
}
