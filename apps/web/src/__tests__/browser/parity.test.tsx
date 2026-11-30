/**
 * The shell's look, where a class list cannot prove it.
 *
 * A unit test can only say which classes were asked for. These read the colours
 * and the boxes the theme actually produced — which is how the front door's main
 * action spent a while as an outline button while every class list looked
 * reasonable.
 */
import { MemoryRouter } from 'react-router-dom'
import { expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import App from '@/App'
import { ThemeProvider } from '@/context/ThemeProvider'

async function mount(path: string) {
  return await render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </ThemeProvider>
  )
}

/**
 * The theme's own answer for a colour token, with no hardcoded palette.
 *
 * The probe sets `background-color`, which does not inherit: a token that is
 * missing or renamed leaves the probe transparent, while a probe on `color`
 * would read the inherited colour — the same value the button falls back to —
 * so a deleted token would compare equal and the check would pass.
 */
function token(name: string): string {
  const probe = document.createElement('div')
  probe.style.backgroundColor = `var(${name})`
  document.body.append(probe)
  const value = getComputedStyle(probe).backgroundColor
  probe.remove()
  return value
}

function style(element: Element, property: string): string {
  return getComputedStyle(element).getPropertyValue(property)
}

function width(element: Element): number {
  return element.getBoundingClientRect().width
}

it('offers the front door action as the filled brand button', async () => {
  await mount('/')
  const cta = page.getByRole('button', { name: /Set up your import/ }).element()
  expect(style(cta, 'background-color')).toBe(token('--brand-fill'))
  expect(style(cta, 'color')).toBe(token('--brand-fill-ink'))
  expect(style(cta, 'border-top-color')).toBe('rgba(0, 0, 0, 0)')
})

it('draws the theme toggle as a bare icon, not a bordered box', async () => {
  await mount('/')
  const toggle = page.getByRole('button', { name: /Switch to .* theme/i })
  const box = toggle.element().getBoundingClientRect()
  expect(box.width).toBe(32)
  expect(box.height).toBe(32)
  expect(style(toggle.element(), 'border-top-color')).toBe('rgba(0, 0, 0, 0)')
})

it('shows the theme you are in and crossfades to the other', async () => {
  await mount('/')
  const toggle = page.getByRole('button', { name: /Switch to .* theme/i })
  const sun = toggle.element().querySelector('svg.lucide-sun')!
  const moon = toggle.element().querySelector('svg.lucide-moon')!

  // Light: the sun is the icon and the moon is scaled out of the way. Showing the
  // current theme is what keeps the meaning of the control.
  expect(width(sun)).toBeGreaterThan(0)
  expect(width(moon)).toBe(0)

  await toggle.click()

  // The pair transitions, so the first frame after the press is still the old
  // pose: poll.
  await expect.poll(() => width(sun)).toBe(0)
  await expect.poll(() => width(moon)).toBeGreaterThan(0)
})

it('keeps a destination row taller than its own avatar', async () => {
  await mount('/connect')
  const row = page
    .getByRole('button')
    .filter({ hasText: 'Privacy-first, decentralized cloud storage' })
    .first()
  const rowBox = row.element().getBoundingClientRect()
  expect(rowBox.height).toBeGreaterThan(60)

  const avatar = row.element().querySelector('span')!
  const avatarBox = avatar.getBoundingClientRect()
  expect(avatarBox.width).toBe(42)
  expect(avatarBox.height).toBe(42)
  // A row shorter than its own avatar is the failure this is here for: the tile
  // was being cropped to a sliver by a size class the call site never asked for.
  expect(avatarBox.y + avatarBox.height).toBeLessThanOrEqual(
    rowBox.y + rowBox.height
  )

  // The chosen mark is ink, not a surface. `text-accent` is shadcn's hover
  // background, so a check drawn with it is white on white while every class list
  // still reads as intended.
  const tick = row.element().querySelectorAll('span')
  expect(style(tick[tick.length - 1]!, 'color')).toBe(token('--accent-ink'))
})

it('wraps a destination row instead of squeezing its description', async () => {
  await page.viewport(390, 900)
  await mount('/connect')
  const row = page
    .getByRole('button')
    .filter({ hasText: 'Privacy-first, decentralized cloud storage' })
    .first()
  // `flex-wrap` is unconditional, so asserting it would be a constant. What
  // varies is where the text lands: beside the avatar in one line when there is
  // room, below it when there is not.
  const [avatar, text] = [...row.element().children] as HTMLElement[]
  expect(text!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    avatar!.getBoundingClientRect().bottom
  )

  const description = row.element().querySelector('small')!
  const lineHeight = Number.parseFloat(style(description, 'line-height'))
  expect(
    Math.round(description.getBoundingClientRect().height / lineHeight)
  ).toBe(1)
})

it('uses the narrow spacing below the learn section breakpoint', async () => {
  await page.viewport(390, 900)
  const { container } = await mount('/')
  const learn = container.querySelector('[aria-label="What Sozos and Sia do"]')!
  expect(style(learn, 'margin-top')).toBe('34px')
  expect(style(learn, 'row-gap')).toBe('16px')

  await page.viewport(1440, 900)
  expect(style(learn, 'margin-top')).toBe('30px')
})
