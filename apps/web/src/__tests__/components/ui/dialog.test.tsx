/**
 * A dialog taller than the window still has to hand over its footer.
 *
 * The dialog is centred and fixed, so a body that grows past the window pushes its
 * top off one edge and its last row off the other, and the page behind it does not
 * scroll — which leaves the action at the bottom of a long body unreachable. The
 * picker's chosen names grow the body one row per name, so this is the shape a
 * person meets after picking several folders.
 */
import { expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'

const ROWS = 30

async function mount() {
  return await render(
    <Dialog open>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Choose what to copy</DialogTitle>
          <DialogDescription>
            A body that outgrows the window.
          </DialogDescription>
        </DialogHeader>
        <div>
          {Array.from({ length: ROWS }, (_, index) => (
            <p key={index}>Row {index + 1}</p>
          ))}
        </div>
        <Button>Copy 3 files</Button>
      </DialogContent>
    </Dialog>
  )
}

it('keeps a dialog taller than the window inside it, and scrolls the rest', async () => {
  // A short window: the body below is taller than this by several times.
  await page.viewport(420, 320)
  await mount()
  const dialog = document.querySelector<HTMLElement>(
    '[data-slot="dialog-content"]'
  )!
  const box = dialog.getBoundingClientRect()
  expect(box.top).toBeGreaterThanOrEqual(0)
  expect(box.bottom).toBeLessThanOrEqual(window.innerHeight)
  // The overflow is carried inside the dialog, because the page behind it is frozen.
  expect(dialog.scrollHeight).toBeGreaterThan(dialog.clientHeight)
  const copy = page.getByRole('button', { name: 'Copy 3 files' })
  dialog.scrollTop = dialog.scrollHeight
  await expect.element(copy).toBeInViewport({ ratio: 1 })
})

it('keeps the close button where the body scrolls past it', async () => {
  await page.viewport(420, 320)
  await render(
    <Dialog open>
      <DialogContent>
        <DialogTitle>Choose what to copy</DialogTitle>
        <div>
          {Array.from({ length: ROWS }, (_, index) => (
            <p key={index}>Row {index + 1}</p>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
  const dialog = document.querySelector<HTMLElement>(
    '[data-slot="dialog-content"]'
  )!
  const closeBox = () =>
    document
      .querySelector('[data-slot="dialog-close"]')!
      .getBoundingClientRect()
  expect(dialog.scrollHeight).toBeGreaterThan(dialog.clientHeight)
  const box = dialog.getBoundingClientRect()
  // The way out is at the top of the dialog before anything scrolls...
  expect(closeBox().top - box.top).toBeLessThan(24)
  dialog.scrollTop = dialog.scrollHeight
  // ...and the last row scrolling past it is the one thing that must not take it away.
  expect(dialog.scrollTop).toBeGreaterThan(0)
  expect(closeBox().top).toBeGreaterThanOrEqual(box.top)
  expect(closeBox().bottom).toBeLessThanOrEqual(box.bottom)
})
