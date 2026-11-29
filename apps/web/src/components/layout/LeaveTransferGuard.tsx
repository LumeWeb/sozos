import {
  createContext,
  useContext,
  useEffect,
  useReducer,
  type Dispatch,
  type ReactNode
} from 'react'
import {
  guarding,
  IDLE,
  LeaveAction,
  leaveReducer,
  type LeaveEvent
} from './leave-state'
import { useLocation, useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useMigration } from '@/context'

const TRANSFER = '/transfer'
const LeaveBlocked = createContext(false)

/** True while the status screen is being held in front of the person. */
export function useLeaveBlocked() {
  return useContext(LeaveBlocked)
}

/**
 * A safety net around the one screen that says what happened to each file.
 *
 * Copies run in the migration provider, so leaving the screen does not stop them. What it costs is the report of which copies Sia confirmed. While a copy or a preview is still in flight, a back button, a
 * stale bookmark, or a typed address answers to this: the status screen stays
 * put, and the question is asked over it. Leaving stays one click away.
 */
export function LeaveTransferProvider({ children }: { children: ReactNode }) {
  const { isExecuting, previewStates } = useMigration()
  const location = useLocation()
  const navigate = useNavigate()
  const [state, dispatch] = useReducer(leaveReducer, IDLE)

  const previewsWaiting = Object.values(previewStates ?? {}).some((sizes) =>
    Object.values(sizes).some((size) => size === 'waiting')
  )
  const copying = isExecuting || previewsWaiting
  const away = location.pathname !== TRANSFER
  const blocked = guarding(state) && away
  const open = state.target !== null

  useEffect(() => {
    dispatch({
      kind: LeaveAction.Route,
      onStatus: location.pathname === TRANSFER,
      copying
    })
  }, [copying, location.pathname])

  useEffect(() => {
    // Only the status screen asks the question: a transfer running while the
    // person is somewhere else is already the thing they chose.
    if (blocked)
      dispatch({ kind: LeaveAction.Attempt, target: location.pathname })
  }, [blocked, location.pathname])

  useEffect(() => {
    if (!copying) return
    // A reload or a closed tab is the one exit a dialog cannot cover.
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [copying])

  const stay = () => dispatch({ kind: LeaveAction.Stay })
  const leave = () => {
    const target = state.target
    dispatch({ kind: LeaveAction.Leave })
    // The status screen stays one Back press away.
    if (target) void navigate(target)
  }

  return (
    <LeaveBlocked.Provider value={blocked}>
      {children}
      <LeaveQuestion
        open={open}
        copying={isExecuting}
        dispatch={dispatch}
        onStay={stay}
        onLeave={leave}
      />
    </LeaveBlocked.Provider>
  )
}

/**
 * The question itself: what is still running, and the two answers.
 *
 * It is drawn from `open` alone, so the dialog cannot outlive the value that
 * decided to show it.
 */
function LeaveQuestion({
  open,
  copying,
  dispatch,
  onStay,
  onLeave
}: {
  open: boolean
  /** A copy is running; the sentence names previews otherwise. */
  copying: boolean
  dispatch: Dispatch<LeaveEvent>
  onStay: () => void
  onLeave: () => void
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) dispatch({ kind: LeaveAction.Stay })
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Leave the import screen?</DialogTitle>
          <DialogDescription
            render={<div className="grid gap-3 [&>p]:leading-body" />}
          >
            <p>
              {copying
                ? 'Sozos is still copying your files. Leaving this screen doesn’t stop them, but this is the only place that says which copies Sia confirmed.'
                : 'Sozos is still making image previews. Leaving this screen doesn’t stop them, but this is the only place that says which previews were confirmed.'}
            </p>
            <p>
              Your record of each file stays in this browser. Nothing already
              confirmed is lost.
            </p>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" size="app" onClick={onLeave}>
            Leave
          </Button>
          <Button size="app" onClick={onStay}>
            Stay on this screen
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
