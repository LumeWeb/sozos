import { useEffect, useRef, useState } from 'react'
import { ExecutionStatus, type TransferSnapshot } from '@sozos/contracts'
import { openRun, type OpenRun } from './mock'
import { prepareJob, type Prepared, type Receipt } from './job'

/**
 * A consumer of the published packages, on one screen.
 *
 * Prepare a job, read the plan it produced, approve that plan, execute it once.
 * The page exists to show what the packages hand out and what they refuse: the
 * plan is displayed as data before anything is copied, and a second execution is
 * an error rather than a retry.
 */
type Stage = 'idle' | 'preparing' | 'prepared' | 'running' | 'done' | 'failed'

const show = (value: unknown) => JSON.stringify(value, null, 2)
const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure)

export function App() {
  const [stage, setStage] = useState<Stage>('idle')
  const [status, setStatus] = useState('Idle')
  const [plan, setPlan] = useState('No prepared job.')
  const [progress, setProgress] = useState('No execution.')
  const [receipt, setReceipt] = useState('No receipt.')
  const [error, setError] = useState('')
  // Whether a job this page can still read is behind the stage: a preparation
  // that failed has no receipt to show, and the button that reads one is not
  // offered for it.
  const [retained, setRetained] = useState(false)
  // Effects outlive a render: the job, the run it belongs to and the abort
  // controller are held here, not in state.
  const held = useRef<{
    run?: OpenRun | undefined
    job?: Prepared | undefined
    operation?: AbortController | undefined
    /** The generation whose preparation is in flight, if one is. */
    preparing?: number | undefined
    generation: number
  }>({ generation: 0 })

  useEffect(() => {
    const owned = held.current
    function leave() {
      owned.generation++
      // The review that was being prepared belongs to the generation just retired.
      owned.preparing = undefined
      const job = owned.job
      const operation = owned.operation
      owned.job = undefined
      owned.operation = undefined
      operation?.abort()
      job?.abandon()
    }
    function hidden() {
      leave()
      // Nothing is in flight once the page is hidden, and the stage it was showing
      // is not the stage it comes back to.
      setRetained(false)
      setStage('idle')
      setStatus('Page abandoned; prepare a fresh review')
      setPlan('No prepared job.')
    }
    function restored(event: PageTransitionEvent) {
      if (!event.persisted) return
      leave()
      setRetained(false)
      setStage('idle')
      setStatus('Page abandoned; prepare a fresh review')
      setPlan('No prepared job.')
      setProgress('No execution.')
      setReceipt(show({ phase: 'abandoned', cleanupComplete: false }))
    }
    window.addEventListener('pagehide', hidden)
    window.addEventListener('pageshow', restored)
    return () => {
      window.removeEventListener('pagehide', hidden)
      window.removeEventListener('pageshow', restored)
      leave()
      void owned.run?.close()
      owned.run = undefined
    }
  }, [])

  async function prepare() {
    const owned = held.current
    if (owned.preparing !== undefined) return
    if (owned.job) {
      // A new review is a new plan; the old one is retired, not re-approved.
      owned.job.abandon()
      owned.job = undefined
    }
    const version = ++owned.generation
    owned.preparing = version
    // Held here as well as on the ref: a person who leaves while the run is
    // opening clears the ref, and this preparation still needs its own signal.
    const operation = new AbortController()
    owned.operation = operation
    setStage('preparing')
    setStatus('Preparing the plan')
    setPlan('No prepared job.')
    setReceipt('No receipt.')
    setError('')
    setRetained(false)
    try {
      let run = owned.run
      if (!run) {
        const opened = await openRun()
        // A run is answered for as long as it is owned; one whose review ended
        // while it was opening is closed here rather than left behind.
        if (version !== owned.generation) {
          await opened.close()
          return
        }
        owned.run = run = opened
      }
      const job = await prepareJob(run, {
        signal: operation.signal,
        onSnapshot: (snapshot: TransferSnapshot) => {
          if (version !== owned.generation) return
          setProgress(show(snapshot))
          setStatus(snapshot.status)
        }
      })
      if (version !== owned.generation) {
        job.abandon()
        return
      }
      owned.job = job
      setRetained(true)
      setPlan(show(job.plan))
      setStage('prepared')
      setStatus('Prepared; nothing has been copied')
    } catch (failure) {
      if (version !== owned.generation) return
      setStage('failed')
      setError(message(failure))
      setStatus('Preparation failed')
    } finally {
      // Only the preparation that owns the flag may release it.
      if (owned.preparing === version) owned.preparing = undefined
    }
  }

  async function approve() {
    const owned = held.current
    const version = owned.generation
    const job = owned.job
    if (!job) return
    setStage('running')
    setStatus('Executing the approved plan')
    setError('')
    try {
      const snapshot = await job.execute()
      // An execution that outlived its review says nothing about the page: the
      // job it ran belongs to a generation that has been retired.
      if (version !== owned.generation) return
      // `execute` resolves when the pool has drained, not when every item
      // committed: the snapshot is what says whether this copy did.
      if (snapshot.status !== ExecutionStatus.Completed) {
        setStage('failed')
        setError(`Execution finished ${snapshot.status}`)
        setStatus('Execution failed')
        return
      }
    } catch (failure) {
      if (version !== owned.generation) return
      setStage('failed')
      setError(message(failure))
      setStatus('Execution failed')
      return
    }
    if (version !== owned.generation) return
    // The copy committed: what follows reads the ledger, and a ledger that cannot
    // be read is reported as that, not as an execution that failed.
    setStage('done')
    setStatus('Executed')
    try {
      const report: Receipt = await job.receipt()
      if (version !== owned.generation) return
      setReceipt(show(report))
    } catch (failure) {
      if (version !== owned.generation) return
      setError(message(failure))
    }
  }

  async function read() {
    const owned = held.current
    const version = owned.generation
    const job = owned.job
    if (!job) return
    try {
      const report: Receipt = await job.receipt()
      // A ledger read that outlived its review says nothing about the page.
      if (version !== owned.generation) return
      setReceipt(show(report))
    } catch (failure) {
      if (version !== owned.generation) return
      setError(message(failure))
    }
  }

  const prepared = stage === 'prepared'
  // Approving needs a job to approve: the page can be on the prepared stage with
  // nothing behind it if the job was retired while it stood there.
  const approvable = prepared && retained
  return (
    <main className="page">
      <h1>Sozos consumer harness</h1>
      <p className="lead">
        The published packages, driven on one screen: prepare a job, read the
        plan it produced, approve <em>that</em> plan, execute it once. The
        storage service behind it is a fixture; the transport, worker,
        coordinator and writer are the packages&apos;.
      </p>
      <p className="status" data-testid="status">
        {status}
      </p>
      <div className="actions">
        <button
          type="button"
          onClick={() => void prepare()}
          disabled={stage === 'running' || stage === 'preparing'}
        >
          {prepared ? 'Prepare a fresh review' : 'Prepare a job'}
        </button>
        <button
          type="button"
          onClick={() => void approve()}
          disabled={!approvable}
        >
          Approve and execute
        </button>
        <button type="button" onClick={() => void read()} disabled={!retained}>
          Read receipt
        </button>
      </div>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      <section>
        <h2>Detached plan</h2>
        <pre data-testid="plan">{plan}</pre>
      </section>
      <section>
        <h2>Coordinator snapshot</h2>
        <pre data-testid="progress">{progress}</pre>
      </section>
      <section>
        <h2>Receipt</h2>
        <pre data-testid="receipt">{receipt}</pre>
      </section>
    </main>
  )
}
