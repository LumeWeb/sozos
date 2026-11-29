import type { Meta, StoryObj } from '@storybook/react-vite'
import { BlockField } from '../components/steps/transfer/BlockField'

/**
 * The block field at the three scales the design shard names.
 *
 * Six blocks, then eighty-seven, then four thousand eight hundred: the same
 * component a group draws, with the ratio printed only where the box cannot hold a
 * cell per block. One strip of ten-pixel cells at every scale; a group too large
 * for one cell per block prints its ratio underneath.
 */
const SLAB = 40 * 1024 * 1024

const meta = {
  title: 'Import/Block field ladder',
  component: BlockField,
  parameters: {
    frame: 'panel'
  }
} satisfies Meta<typeof BlockField>

export default meta
type Story = StoryObj<typeof meta>

const bins = (count: number, committed: number) =>
  Array.from({ length: count }, (_, index) => ({
    bytes: SLAB,
    committed: index < committed
  }))

export const SixBlocks: Story = {
  args: { bins: bins(6, 3), slabBytes: SLAB, label: 'Blocks in group 2 of 6' }
}

export const EightySevenBlocks: Story = {
  args: {
    bins: bins(87, 41),
    slabBytes: SLAB,
    label: 'Blocks in group 2 of 6'
  }
}

export const FourThousandEightHundredBlocks: Story = {
  args: {
    bins: Array.from({ length: 600 }, (_, index) => ({
      bytes: SLAB * 8,
      committed: index < 273
    })),
    slabBytes: SLAB,
    label: 'Blocks in group 2 of 6'
  }
}

/**
 * The same field at the sizes a real import arrives in.
 *
 * A block is one slab's payload, so the count is the import's size divided by
 * the slab; the strip is the same ten-pixel block every time, and what changes
 * is how many blocks a cell stands for. At a gigabyte every block has its own
 * cell. At a terabyte one cell is a few hundred blocks, and the note under the
 * strip says so.
 */
const GIB = 1024 ** 3
const TIB = 1024 ** 4

function bytesAsBins(bytes: number) {
  const blocks = Math.ceil(bytes / SLAB)
  return Array.from({ length: blocks }, (_, index) => ({
    bytes: SLAB,
    committed: index < Math.floor(blocks / 2)
  }))
}

export const OneGigabyte: Story = {
  args: {
    bins: bytesAsBins(1 * GIB),
    slabBytes: SLAB,
    label: 'Blocks in group 2 of 6'
  }
}

export const TenGigabytes: Story = {
  args: {
    bins: bytesAsBins(10 * GIB),
    slabBytes: SLAB,
    label: 'Blocks in group 2 of 6'
  }
}

export const FiftyGigabytes: Story = {
  args: {
    bins: bytesAsBins(50 * GIB),
    slabBytes: SLAB,
    label: 'Blocks in group 2 of 6'
  }
}

export const OneHundredGigabytes: Story = {
  args: {
    bins: bytesAsBins(100 * GIB),
    slabBytes: SLAB,
    label: 'Blocks in group 2 of 6'
  }
}

export const FiveHundredGigabytes: Story = {
  args: {
    bins: bytesAsBins(500 * GIB),
    slabBytes: SLAB,
    label: 'Blocks in group 2 of 6'
  }
}

export const OneTerabyte: Story = {
  args: {
    bins: bytesAsBins(1 * TIB),
    slabBytes: SLAB,
    label: 'Blocks in group 2 of 6'
  }
}

/**
 * A gigabyte on its way, before the commit answers.
 *
 * Nothing is confirmed yet and twelve blocks have been sent, so the strip is
 * twelve faint cells and the figure says what it counts. The same field turns solid
 * in one step when the destination confirms the group, because one finalize pins
 * every slab of a bin.
 */
export const SendingOneGigabyte: Story = {
  args: {
    bins: Array.from({ length: 26 }, () => ({ bytes: SLAB, committed: false })),
    slabBytes: SLAB,
    sent: 12,
    label: 'Blocks in group 2 of 6'
  }
}

/**
 * Ten gigabytes on its way: one cell stands for three blocks, so the strip moves
 * in threes and never claims a block before its own last part arrived.
 */
export const SendingTenGigabytes: Story = {
  args: {
    bins: Array.from({ length: 256 }, () => ({
      bytes: SLAB,
      committed: false
    })),
    slabBytes: SLAB,
    sent: 150,
    label: 'Blocks in group 2 of 6'
  }
}
