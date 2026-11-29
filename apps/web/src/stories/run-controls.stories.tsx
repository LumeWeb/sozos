import type { Meta, StoryObj } from '@storybook/react-vite'
import { RunControls } from '@/components/steps/transfer/RunControls'
import { ImportStage } from '@/components/steps/ImportStage'
import { RunPhase } from '@/components/steps/transfer/run-figures'

/**
 * The one control the run screen offers, one story per phase.
 *
 * The rule these stories make visible: a button that would do nothing is left out.
 * Running offers Pause; pausing offers the same press disabled, because the
 * request is in flight; paused offers Continue, because the engine still holds the
 * job. A run that stopped offers nothing here: the loop that `continue` unpauses
 * has returned, and the run notices carry the next import instead.
 */
const meta = {
  title: 'Import/Run controls',
  component: RunControls,
  args: { onPause: () => {}, onContinue: () => {} },
  // Rendered inside the frame the app gives it, so the edge is the app's edge.
  parameters: { frame: 'panel' }
} satisfies Meta<typeof RunControls>

export default meta
type Story = StoryObj<typeof meta>

export const RunningCanBePaused: Story = { args: { phase: RunPhase.Running } }
export const APauseRequestIsStillAPress: Story = {
  args: { phase: RunPhase.Pausing }
}
export const PausedOffersContinue: Story = { args: { phase: RunPhase.Paused } }
export const AnInterruptedRunHasNothingToPress: Story = {
  args: { phase: RunPhase.Interrupted }
}
export const NothingLeftToAskAbout: Story = {
  args: { phase: RunPhase.Complete }
}
export const NothingStartedYet: Story = { args: { phase: RunPhase.Nothing } }

// A step frame: the words above the region, and the way back when there is one.
export const AStepWithAWayBack: StoryObj<typeof ImportStage> = {
  render: () => (
    <ImportStage
      kicker="Step 2 of 3"
      title="Choose files."
      lead="Pick what this import should carry. Nothing is copied until you confirm."
      back={{ label: 'Back to setup', to: '/connect' }}
      region="choosing"
    >
      <p className="text-sm text-ink-faint">The list goes here.</p>
    </ImportStage>
  )
}
