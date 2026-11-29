import { useCallback, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { messageOf } from '@sozos/contracts'

/**
 * The two presses that end a review.
 *
 * Both are one-way: starting leaves for the status screen, finishing hides the
 * reminder. Neither may be pressed twice, so the second press in the same tick is
 * the same press. The buttons are disabled by the same answer that refuses the
 * start, and the screen shows its reason, so a press that arrives may proceed.
 *
 * The start claims the run first and changes the URL second, in that order and
 * in one tick. The router admits the status URL only while a run exists for the
 * plan on screen, so leaving before the run is claimed is a URL with nothing
 * behind it, and the guard would send the person back to the picker while the
 * copy went on unwatched.
 *
 * That ordering is why the press is held in two states rather than run through
 * `useActionState`: an action's updates arrive in a transition, so the run would
 * be claimed after the URL had already changed.
 */
export function useReviewRun({
  ready,
  finishable,
  start,
  finish,
  onFinished
}: {
  ready: boolean
  finishable: boolean
  start: () => Promise<void>
  finish: () => Promise<void>
  onFinished: () => void
}) {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const begin = useCallback(async () => {
    if (!ready || busy) return
    setBusy(true)
    setError(null)
    try {
      const entered = start()
      navigate('/transfer')
      await entered
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }, [busy, navigate, ready, start])

  const complete = useCallback(async () => {
    if (!finishable || busy) return
    setBusy(true)
    setError(null)
    try {
      await finish()
      onFinished()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }, [busy, finish, finishable, onFinished])

  return { busy, error, begin, complete }
}
