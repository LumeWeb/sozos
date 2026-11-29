import type { Meta, StoryObj } from '@storybook/react-vite'
import { PartsField } from '../components/steps/transfer/PartsField'
import { BLOCK_CELLS, seedOf } from '../components/steps/transfer/parts-field'

/**
 * The block field, at the counts the write session actually reports.
 *
 * Cells light in the order shards arrive, so a half-sent block shows scattered
 * cells. The three stories are nothing yet, most of a block, and a block with more
 * parts than cells.
 */
const meta = {
  title: 'Import/Block field',
  component: PartsField,
  parameters: {
    frame: 'panel'
  }
} satisfies Meta<typeof PartsField>

export default meta
type Story = StoryObj<typeof meta>

export const NothingSentYet: Story = {
  args: {
    parts: 0,
    totalParts: BLOCK_CELLS,
    seed: seedOf('/synthetic/file-a.bin'),
    label: 'Sending the block to Sia'
  }
}

export const MostOfOneBlock: Story = {
  args: {
    parts: 22,
    totalParts: BLOCK_CELLS,
    seed: seedOf('/synthetic/file-a.bin'),
    label: 'Sending the block to Sia'
  }
}

export const MorePartsThanCells: Story = {
  args: {
    parts: 43,
    totalParts: 120,
    seed: seedOf('/synthetic/file-d.bin'),
    label: 'Sending the block to Sia'
  }
}
