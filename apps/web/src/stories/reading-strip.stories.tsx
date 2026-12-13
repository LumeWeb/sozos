import type { Meta, StoryObj } from '@storybook/react-vite'
import { ReadingStrip } from '@/components/steps/source/ReadingStrip'

/**
 * A reading in progress, at the counts a person meets it.
 *
 * The strip appears while a folder is being read, and its state lives inside the
 * control that starts the reading, so the counts are drawn here rather than reached
 * by waiting on a drive.
 */
const meta = {
  title: 'Source/Reading',
  component: ReadingStrip,
  parameters: { frame: 'panel' }
} satisfies Meta<typeof ReadingStrip>

export default meta
type Story = StoryObj<typeof meta>

/** A reading that has only just started: the count is the sign that it has. */
export const JustStarted: Story = {
  args: { files: 0, onStop: () => undefined }
}

export const OneFile: Story = {
  args: { files: 1, onStop: () => undefined }
}

export const ManyFiles: Story = {
  args: { files: 1200, onStop: () => undefined }
}
