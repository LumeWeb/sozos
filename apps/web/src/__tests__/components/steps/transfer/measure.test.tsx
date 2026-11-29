import { expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Measure } from '@/components/steps/transfer/Measure'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'

async function mount() {
  return await render(
    <TooltipProvider>
      <Measure
        name="Blocks committed"
        value="3 of 7"
        question="What a block is"
        explanation="Sia saves your files in blocks of about 40 MB."
      />
    </TooltipProvider>
  )
}

it('names the measure and its figure on one line', async () => {
  await mount()
  await expect.element(page.getByText('Blocks committed')).toBeVisible()
  await expect.element(page.getByText('3 of 7')).toBeVisible()
})

it('explains the measure to a pointer and to a keyboard', async () => {
  await mount()
  // The name and the figure are the reading; the question mark is the help.
  const help = page.getByRole('button', { name: 'What a block is' })
  await userEvent.hover(help)
  await page.getByText('Sia saves your files in blocks of about 40 MB.')
  await userEvent.unhover(help)
  // A keyboard reaches the same words: the trigger opens on focus.
  await userEvent.tab()
  await page.getByText('Sia saves your files in blocks of about 40 MB.')
})
