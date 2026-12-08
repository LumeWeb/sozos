import type { Meta, StoryObj } from '@storybook/react-vite'
import { RunNotices } from '@/components/steps/transfer/RunNotices'
import { RunPhase } from '@/components/steps/transfer/run-figures'

/**
 * What the run says when something went wrong, one story per kind of failure.
 *
 * A failed commit, a copy nobody can account for, and a finished run with errors
 * each ask for a different response, so each gets a story of its own.
 */
const meta = {
  title: 'Import/Run notices',
  component: RunNotices,
  args: {
    phase: RunPhase.Complete,
    importCount: 12,
    migrationError: null,
    unknown: 0,
    blockFailure: undefined,
    onStartAnother: () => {}
  },
  // Rendered inside the frame the app gives it, so the edge is the app's edge.
  parameters: { frame: 'panel' }
} satisfies Meta<typeof RunNotices>

export default meta
type Story = StoryObj<typeof meta>

// Every file landed; there is nothing to say and nothing to press.
export const EverythingLanded: Story = {}

// The tab was measuring, so the run it just finished can be handed over as a file
// beside the next import.
export const AFinishedRunThatWasMeasured: Story = {
  args: { onDownloadReport: () => {} }
}

// A commit failed for the group it carried, so the count is files.
export const ABlockThatFailed: Story = {
  args: {
    phase: RunPhase.Paused,
    blockFailure: { count: 3, itemIds: ['a', 'b', 'c'] }
  }
}

// A copy nobody can account for may have landed, so the words do not promise a
// retry will be free.
export const ACopyNobodyCanAccountFor: Story = {
  args: { phase: RunPhase.Checking, unknown: 1 }
}

// The run stopped because something outside the plan broke, and the message is
// the whole of what the app knows.
export const TheRunItselfBroke: Story = {
  args: {
    phase: RunPhase.Interrupted,
    migrationError: 'The Sia app stopped answering during the last commit.'
  }
}

// Finished, but some files did not land.
export const FinishedWithErrors: Story = {
  args: {
    phase: RunPhase.Complete,
    blockFailure: { count: 2, itemIds: ['a', 'b'] }
  }
}
