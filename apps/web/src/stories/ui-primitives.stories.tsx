import type { Meta, StoryObj } from '@storybook/react-vite'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Progress } from '@/components/ui/progress'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'

/**
 * The controlled vocabulary: a person sees two kinds of button and three sizes,
 * two kinds of note, one checkbox and one progress bar, and no screen invents a
 * fourth.
 *
 * The stories show what the system allows without reading every screen that uses
 * it.
 */
const meta = {
  title: 'System/Controls',
  component: Button
} satisfies Meta<typeof Button>

export default meta
type Story = StoryObj<typeof meta>

// Soft fills the action the screen is for; plain is the way out of it.
export const TwoKindsOfButton: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3 p-6">
      <Button variant="soft" size="app">
        Continue import
      </Button>
      <Button variant="plain" size="app">
        Forget local record
      </Button>
      <Button variant="outline" size="app">
        Keep record
      </Button>
      <Button size="app" disabled>
        Waiting for accounts
      </Button>
    </div>
  )
}

export const ThreeSizes: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3 p-6">
      <Button size="icon" aria-label="Expand folder">
        +
      </Button>
      <Button size="sm">Small</Button>
      <Button size="app">App</Button>
    </div>
  )
}

// A note describes what happened; an instruction says what to do next.
export const TwoKindsOfNote: Story = {
  render: () => (
    <div className="grid max-w-140 gap-4 p-6">
      <Alert variant="note">
        <AlertTitle>Forgetting affects only this browser.</AlertTitle>
        <AlertDescription>
          Files in Sia and your cloud drive stay as they are.
        </AlertDescription>
      </Alert>
      <Alert variant="instruction">
        <AlertDescription>
          Connect a Sia app before choosing files.
        </AlertDescription>
      </Alert>
    </div>
  )
}

// A checkbox holds one decision and shows three states; a folder's box shows
// whether any of its rows are picked.
export const ACheckboxWithThreeStates: Story = {
  render: () => (
    <div className="flex items-center gap-6 p-6">
      <Checkbox aria-label="Unchecked" checked={false} />
      <Checkbox aria-label="Checked" checked />
      <Checkbox aria-label="Some of its files" indeterminate />
      <Checkbox aria-label="Disabled" disabled />
    </div>
  )
}

// Progress shows what was observed. A stalled run keeps the last value.
export const ProgressIsAMeasurement: Story = {
  render: () => (
    <div className="grid max-w-105 gap-4 p-6">
      <Progress value={0} aria-label="Nothing sent yet" />
      <Progress value={35} aria-label="One file of three" />
      <Progress value={100} aria-label="Every file confirmed" />
    </div>
  )
}

// One dialog treatment: every question answers in the footer, and the panel has
// no close button.
export const OneDialogTreatment: Story = {
  render: () => (
    <Dialog open>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Cancel this saved import?</DialogTitle>
          <DialogDescription>
            Cancelling removes the saved selection from this browser. It does
            not delete files from Sia or your cloud drive.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline">Keep record</Button>
          <Button>Cancel saved import</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * A dialog longer than the window, with its answer still in reach.
 *
 * The body is the only part that scrolls. The header says what is being asked
 * and the footer holds the two presses that end it, and neither one moves: a
 * review of forty conflicts is taller than any viewport, and the person reading
 * the last row must not have to scroll back to find the button that accepts it.
 */
export const ADialogTallerThanTheWindow: Story = {
  render: () => (
    <Dialog open>
      <DialogContent
        showCloseButton={false}
        className="grid max-h-[92vh] w-full max-w-dialog grid-rows-[auto_minmax(0,1fr)_auto] gap-3 overflow-hidden"
      >
        <DialogHeader>
          <DialogTitle>Check before importing.</DialogTitle>
          <DialogDescription>
            Check your choices below. Nothing will be copied until you confirm.
          </DialogDescription>
        </DialogHeader>
        <ScrollArea className="-mx-4 min-h-0">
          <div className="flex flex-col gap-3 px-4">
            {Array.from({ length: 40 }, (_, row) => (
              <p key={row} className="border-t border-line-soft py-2.5 text-xs">
                Row {row + 1}: a file already in the destination.
              </p>
            ))}
          </div>
        </ScrollArea>
        <DialogFooter>
          <Button variant="plain" size="app">
            Change selection
          </Button>
          <Button size="app">Start import</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
