import { expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BlockField } from '@/components/steps/transfer/BlockField'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

/**
 * The block field, at the box it is given.
 *
 * Chromium lays the box out for real, so the width that decides the scale is the
 * width of the container the field is rendered into. The cell is ten pixels and
 * the gap two, so a 250px box holds twenty-one cells. The arithmetic behind the
 * cells is pinned in `run-blocks.test.ts`.
 */
async function mount(
  bins: Parameters<typeof BlockField>[0]['bins'],
  width = 250
) {
  return await render(
    <div style={{ width }}>
      <BlockField bins={bins} slabBytes={40} label="Blocks in group 2 of 6" />
    </div>
  )
}

const bins = (count: number, committed: number) =>
  Array.from({ length: count }, (_, index) => ({
    bytes: 40,
    committed: index < committed
  }))

it('draws one cell per block when the box has room', async () => {
  await mount(bins(10, 6))
  const field = page.getByRole('progressbar', {
    name: 'Blocks in group 2 of 6'
  })
  expect(field.element().querySelectorAll('[data-cell]').length).toBe(10)
  expect(field.element().querySelectorAll('[data-lit]').length).toBe(6)
  expect(field.element().getAttribute('aria-valuenow')).toBe('6')
  expect(field.element().getAttribute('aria-valuemax')).toBe('10')
  await expect.element(page.getByText(/scale 1:/)).not.toBeInTheDocument()
})

it('states the ratio once a cell stands for more than one block', async () => {
  await mount(bins(200, 100))
  // Twenty-one cells fit, so a cell stands for ten blocks of the two hundred:
  // twenty cells, and a hundred committed blocks fill ten of them.
  const field = page.getByRole('progressbar', {
    name: 'Blocks in group 2 of 6'
  })
  expect(field.element().querySelectorAll('[data-cell]').length).toBe(20)
  expect(field.element().querySelectorAll('[data-lit]').length).toBe(10)
  await expect
    .element(page.getByText('1 cell = 10 blocks · scale 1:10'))
    .toBeVisible()
})

it('draws no cells before the box has a width, and still holds the box', async () => {
  await mount(bins(10, 6), 0)
  const field = page.getByRole('progressbar', {
    name: 'Blocks in group 2 of 6'
  })
  expect(field.element().querySelectorAll('[data-cell]').length).toBe(0)
  // The count is known before the scale is: it comes from the plan.
  expect(field.element().getAttribute('aria-valuemax')).toBe('10')
})

/**
 * The same field while a group is on its way: the figure names the state it
 * counts, and the cells carry two of them. A block whose parts have arrived is
 * on the wire; a block is confirmed only when the commit answers.
 */
const SLAB = 40 * 1024 ** 2
const GIB = 1024 ** 3

async function mountStrip(
  sent: number | undefined,
  committed = false,
  bytes = GIB
) {
  return await render(
    <div style={{ width: 400 }}>
      <TooltipProvider>
        <BlockField
          bins={[{ bytes, committed }]}
          slabBytes={SLAB}
          {...(sent === undefined ? {} : { sent })}
          label="Blocks in group 1"
        />
      </TooltipProvider>
    </div>
  )
}

const cells = (slot: 'lit' | 'sent') =>
  document.querySelectorAll(`[data-slot=run-blocks] i[data-${slot}]`).length

it('counts a gigabyte as twenty-six blocks of forty megabytes', async () => {
  // 1 GiB over 40 MiB is 25.6 slabs, and Sia pads the last one: 26 blocks.
  const { container } = await mountStrip(undefined)
  await expect.element(page.getByText('0 of 26')).toBeVisible()
  expect(container.querySelectorAll('[data-slot=run-blocks] i').length).toBe(26)
})

it('names blocks sent while the commit is in flight', async () => {
  await mountStrip(12)
  // The label and the figure both say the same thing, and it is not confirmation.
  await expect.element(page.getByText('Blocks sent')).toBeVisible()
  await expect.element(page.getByText('12 of 26 sent')).toBeVisible()
  expect(cells('sent')).toBe(12)
  expect(cells('lit')).toBe(0)
  const bar = page.getByRole('progressbar').element()
  expect(bar.getAttribute('aria-valuenow')).toBe('12')
  expect(bar.getAttribute('aria-valuetext')).toBe(
    '12 of 26 blocks sent, 0 confirmed'
  )
})

it('turns the whole group solid when the commit answers', async () => {
  await mountStrip(undefined, true)
  await expect.element(page.getByText('Blocks committed')).toBeVisible()
  await expect.element(page.getByText('26 of 26')).toBeVisible()
  expect(cells('lit')).toBe(26)
  expect(cells('sent')).toBe(0)
  await expect
    .element(page.getByRole('progressbar'))
    .toHaveAttribute('aria-valuetext', '26 of 26 blocks confirmed')
})

it('shows one square for a group that is one block', async () => {
  // The small-file case: 156 KB is one padded slab, so the strip is one square and
  // the pieces beside it are the same wait at that block's size.
  const { container } = await mountStrip(0, false, 156 * 1024)
  await expect.element(page.getByText('0 of 1')).toBeVisible()
  expect(container.querySelectorAll('[data-slot=run-blocks] i').length).toBe(1)
})
