/**
 * The declaration React reads has to survive both callers: the adapter that
 * renders a component (which turns it off after each of its own calls) and a
 * spec that calls `act` itself (which must not be cleared by an adapter reset
 * that lands inside it).
 */
import { useState } from 'react'
import { expect, it } from 'vitest'
import { render } from 'vitest-browser-react'
import { act } from './act'

function declared(): boolean | undefined {
  return (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT
}

function Counter() {
  const [count, setCount] = useState(0)
  return (
    <button type="button" onClick={() => setCount(count + 1)}>
      {count}
    </button>
  )
}

it('declares the page for the call and gives it back afterwards', async () => {
  const view = await render(<Counter />)
  expect(declared()).toBe(false)

  const seen: (boolean | undefined)[] = []
  await act(async () => {
    seen.push(declared())
    // The adapter's own call: it turns the declaration on and off around this,
    // which must not clear the one this call is holding.
    await view.rerender(<Counter />)
    seen.push(declared())
    document.querySelector('button')?.click()
  })

  expect(seen).toEqual([true, true])
  expect(document.querySelector('button')?.textContent).toBe('1')
  // Leaving it on would make React warn about every update the app makes on its
  // own, which is the traffic the adapter deliberately stays out of.
  expect(declared()).toBe(false)
})
