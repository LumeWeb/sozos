import { ExecutionStatus } from '@sozos/contracts'
import { afterEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import { App } from '../App'
import { openRun, type OpenRun } from '../mock'

/**
 * The harness, driven the way a person drives it: prepare, read the plan, approve
 * it, execute once.
 *
 * What the packages promise is visible from the outside here — the plan as data
 * before anything is copied, one execution, a receipt read from the ledger, and
 * nothing stored when no execution happened.
 */
let run: OpenRun | undefined

afterEach(async () => {
  await run?.close()
  run = undefined
})

/** The JSON a panel is showing, so a case can read what the screen states. */
async function panel(name: string): Promise<Record<string, unknown>> {
  const text = (await page.getByTestId(name).element()).textContent ?? '{}'
  return JSON.parse(text) as Record<string, unknown>
}

it('shows the plan before it is executed, copies once, and keeps a receipt', async () => {
  run = await openRun()
  const screen = await render(<App />)
  try {
    await page.getByRole('button', { name: 'Prepare a job' }).click()
    await expect
      .element(page.getByTestId('status'))
      .toHaveTextContent('Prepared; nothing has been copied')

    // The plan is data, and it is the thing the next press approves.
    const shown = (await panel('plan')) as {
      id: string
      mechanism: string
      items: { state: string }[]
    }
    expect(shown.mechanism).toBe('bytes')
    expect(shown.items).toHaveLength(1)
    expect(shown.items[0]?.state).toBe('pending')

    // Nothing has been stored: the plan exists, the effect does not.
    await expect
      .element(page.getByTestId('receipt'))
      .toHaveTextContent('No receipt.')
    await page.getByRole('button', { name: 'Read receipt' }).click()
    await expect.poll(async () => (await panel('receipt')).objects).toBe(0)

    await page.getByRole('button', { name: 'Approve and execute' }).click()
    await expect
      .element(page.getByTestId('status'))
      .toHaveTextContent('Executed')

    const receipt = (await panel('receipt')) as {
      planId: string
      status: string
      recordVersion: number | null
      items: { state: string; outcome: string | null }[]
      objects: number
    }
    expect(receipt.planId).toBe(shown.id)
    expect(receipt.status).toBe('completed')
    expect(receipt.recordVersion).toBeTypeOf('number')
    expect(receipt.items.map((item) => item.state)).toEqual(['completed'])
    expect(receipt.items.map((item) => item.outcome)).toEqual(['committed'])
    expect(receipt.objects).toBe(1)

    // The coordinator's own snapshot is on the screen as well, not only a summary.
    expect(await panel('progress')).toMatchObject({
      status: ExecutionStatus.Completed
    })

    // Executing spent the plan, not the receipt: the ledger it wrote is still
    // readable afterwards, and reading it again says the same thing.
    await page.getByRole('button', { name: 'Read receipt' }).click()
    expect(await panel('receipt')).toMatchObject({
      planId: shown.id,
      status: ExecutionStatus.Completed,
      objects: 1
    })
  } finally {
    await screen.unmount()
  }
})

it('refuses to execute what it was not given, and a plan it already spent', async () => {
  run = await openRun()
  const screen = await render(<App />)
  try {
    await expect
      .element(page.getByRole('button', { name: 'Approve and execute' }))
      .toBeDisabled()
    await expect
      .element(page.getByTestId('plan'))
      .toHaveTextContent('No prepared job.')

    await page.getByRole('button', { name: 'Prepare a job' }).click()
    await expect
      .element(page.getByTestId('status'))
      .toHaveTextContent('Prepared; nothing has been copied')
    await page.getByRole('button', { name: 'Approve and execute' }).click()
    await expect
      .element(page.getByTestId('status'))
      .toHaveTextContent('Executed')

    // The approved plan is spent: pressing again is refused, not replayed. The
    // button is gone until a fresh review is prepared, which is the refusal.
    await expect
      .element(page.getByRole('button', { name: 'Approve and execute' }))
      .toBeDisabled()
  } finally {
    await screen.unmount()
  }
})

/**
 * A page hidden while a review was being prepared, and a page hidden after one.
 *
 * What was being prepared belongs to the page that was: it is abandoned, the stage
 * it was showing goes with it, and what comes back is idle. The buttons answer for
 * the job as well as the stage — a receipt is offered only for a ledger this page
 * still has — so a retired review takes both presses with it.
 */
it('stops claiming to prepare when the page is hidden mid-preparation', async () => {
  const screen = await render(<App />)
  try {
    // Hidden mid-preparation: nothing is in flight, and the stage says so.
    await page.getByRole('button', { name: 'Prepare a job' }).click()
    window.dispatchEvent(new PageTransitionEvent('pagehide'))
    await expect
      .element(page.getByTestId('status'))
      .toHaveTextContent('Page abandoned; prepare a fresh review')
    await expect
      .element(page.getByRole('button', { name: 'Prepare a job' }))
      .toBeEnabled()
    await expect
      .element(page.getByRole('button', { name: 'Read receipt' }))
      .toBeDisabled()

    // Hidden while standing on a prepared review: its buttons go with the job.
    await page.getByRole('button', { name: 'Prepare a job' }).click()
    await expect
      .element(page.getByRole('button', { name: 'Read receipt' }))
      .toBeEnabled()
    await expect
      .element(page.getByRole('button', { name: 'Approve and execute' }))
      .toBeEnabled()
    window.dispatchEvent(new PageTransitionEvent('pagehide'))
    await expect
      .element(page.getByRole('button', { name: 'Read receipt' }))
      .toBeDisabled()
    await expect
      .element(page.getByRole('button', { name: 'Approve and execute' }))
      .toBeDisabled()

    // Not merely paint: a fresh review is prepared on the same page afterwards.
    await page.getByRole('button', { name: 'Prepare a job' }).click()
    await expect
      .element(page.getByTestId('status'))
      .toHaveTextContent('Prepared; nothing has been copied')
  } finally {
    await screen.unmount()
  }
})
