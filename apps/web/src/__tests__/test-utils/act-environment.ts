/**
 * The page's React act declaration, kept honest for both kinds of caller.
 *
 * React trusts `act(...)` only while `IS_REACT_ACT_ENVIRONMENT` says the page is
 * a test one, and React reads that global each time it decides whether an update
 * belongs to a call. Two callers write it: the adapter that renders a component,
 * which turns it on around its own calls and off after each one, and a spec that
 * drives a hook or a listener directly.
 *
 * The adapter's count does not know about the spec's call. A spec that calls
 * `view.rerender` inside its own `act`, or presses something that does, leaves
 * the adapter's count at zero, and the adapter's reset then clears the
 * declaration while the spec's call is still open — React answers every update
 * that follows with "The current testing environment is not configured to
 * support act(...)". So the declaration is counted here instead of assigned:
 * the adapter's writes are remembered, an open call outranks them, and nothing
 * can clear it but the call that opened it.
 */
let adapterDeclared = false
let openCalls = 0

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  get: () => openCalls > 0 || adapterDeclared,
  set: (declared: boolean) => {
    adapterDeclared = declared
  }
})

/**
 * Run `run` with the page declared a test environment, until the promise it
 * returns settles if it returns one.
 */
export function whileDeclared<T>(run: () => T): T {
  openCalls += 1
  let result: T
  try {
    result = run()
  } catch (error) {
    openCalls -= 1
    throw error
  }
  if (!isThenable(result)) {
    openCalls -= 1
    return result
  }
  return Promise.resolve(result).finally(() => {
    openCalls -= 1
  }) as T
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as PromiseLike<unknown>).then === 'function'
  )
}
