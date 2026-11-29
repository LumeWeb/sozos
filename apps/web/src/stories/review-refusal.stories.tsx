import type { Meta, StoryObj } from '@storybook/react-vite'
import { ReviewRefusal } from '@/components/steps/review/ReviewRefusal'
import { START_REFUSALS } from '@/context/migration/start-refusal'

/**
 * The one case where the answer is about the device. A block's worth of memory
 * could not be committed here, so the start is refused with a place to go.
 */
const meta = {
  title: 'Review/Refusal',
  component: ReviewRefusal,
  parameters: { frame: 'panel' }
} satisfies Meta<typeof ReviewRefusal>

export default meta
type Story = StoryObj<typeof meta>

export const DeviceCannotHoldABlock: Story = {
  args: { reason: START_REFUSALS.device }
}
