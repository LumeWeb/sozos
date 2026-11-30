/**
 * One consumer job, prepared and then — only once it has been shown — executed.
 *
 * The transport, the worker it owns, the coordinator and the writer are the
 * packages', driving the app's real paths: connect, approve, register with the
 * recovery words, then plan and execute through the worker's RPC. The plan is
 * handed out as data, so what is approved is the plan that was shown, not a
 * promise that it still says the same thing.
 */
import {
  ExecutionStatus,
  PlanMechanism,
  type ByteSize,
  type ByteTransferPlan,
  type FileResource,
  type TransferSnapshot
} from '@sozos/contracts'
import { readStoredCheckpoint } from '@sozos/persist'
import { SiaStorageWriter } from '@sozos/sia-storage'
import { BrowserSiaTransport } from '@sozos/sia-worker'
import { TransferCoordinator, browserJobLease } from '@sozos/transfer'
import { createStorage } from 'unstorage'
import memoryDriver from 'unstorage/drivers/memory'
import { fixtureApp, MOCK_ENDPOINT, type OpenRun } from './mock'

const BYTES = Uint8Array.of(83, 105, 97, 0, 255)

/** The approval address arrives by message; a window that never speaks is the
 * failure a wait has to have an end for. */
function waitFor(
  url: () => string | null,
  signal?: AbortSignal
): Promise<string> {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const tick = () => {
      // The caller who left stops waiting here: this preparation holds the turn,
      // and a poll that outlived its caller would freeze the next one behind it.
      if (signal?.aborted) reject(new Error('This job was abandoned'))
      else if (url()) resolve(url()!)
      else if (Date.now() - started > 15_000)
        reject(new Error('The Sia approval never opened'))
      else setTimeout(tick, 50)
    }
    tick()
  })
}

/** The one file this harness moves, in the shape a cloud listing reports. */
const file: FileResource = {
  id: 'file-1',
  name: 'photo.bin',
  path: '/photo.bin',
  parentId: 'root',
  size: BYTES.length as ByteSize,
  modifiedTime: 1000,
  mimeType: 'application/octet-stream'
}

export interface Receipt {
  planId: string
  status: ExecutionStatus | 'prepared'
  /** The version the ledger kept the plan at, or null if nothing was written. */
  recordVersion: number | null
  items: { state: string; outcome: string | null }[]
  /** What the service holds afterwards, read by an outside reader. */
  objects: number
}

export interface Prepared {
  readonly plan: ByteTransferPlan
  /** Execute the plan that was shown. A second call is refused, not replayed. */
  execute(): Promise<TransferSnapshot>
  /** What the ledger says afterwards, and what the service holds. */
  receipt(): Promise<Receipt>
  /** Release the worker and the ledger, in the order the packages ask for. */
  close(): Promise<void>
  /** Give up on effects that may have happened. */
  abandon(): void
}

export interface JobOptions {
  onSnapshot?: (snapshot: TransferSnapshot) => void
  signal?: AbortSignal
}

/**
 * This harness's worker, built here and handed to the transport rather than
 * substituted for the one it would build: a built page names its worker chunks by
 * hash, so recognising the transport's own worker by its URL is a check that only
 * holds on a dev server. The worker announces the approval address it mints, and
 * that address belongs to this preparation, so it is held here and not shared.
 */
function harnessWorker(binding: unknown) {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), {
    type: 'module'
  })
  let minted: string | null = null
  worker.addEventListener('message', (event) => {
    const data = event.data as { kind?: string; url?: string }
    if (data.kind === 'sozos-approval' && data.url) minted = data.url
  })
  worker.postMessage({ kind: 'sozos-consumer-binding', binding })
  return {
    worker,
    /** The address the worker minted, which the run keys its approvals by. */
    minted: () => minted
  }
}

/**
 * A page has one `window.Worker`, so a preparation that starts while another is
 * still substituted would be handed the real worker and would register against
 * nothing. Preparations therefore run one at a time.
 */
let turn: Promise<unknown> = Promise.resolve()

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = turn.then(work, work)
  turn = next.then(
    () => undefined,
    () => undefined
  )
  return next
}

/** Prepare a job: connect, register, and ask the coordinator for a plan. */
export function prepareJob(
  run: OpenRun,
  options: JobOptions = {}
): Promise<Prepared> {
  return inTurn(() => prepare(run, options))
}

async function prepare(
  run: OpenRun,
  { onSnapshot, signal }: JobOptions = {}
): Promise<Prepared> {
  // An abort that arrived before this call has no event left to fire, and the
  // review it asked for does not exist: none is made.
  if (signal?.aborted) throw new Error('This job was abandoned')
  const storage = createStorage({ driver: memoryDriver() })
  let disposed = false
  let executed = false
  const harness = harnessWorker({
    registration: run.registration,
    credential: run.registration.credential,
    owner: run.owner,
    phrase: run.phrase
  })
  const transport = new BrowserSiaTransport(MOCK_ENDPOINT, harness.worker)
  const abandon = () => {
    if (disposed) return
    disposed = true
    // The transport owns the worker it was handed, so disposing it retires both.
    transport.dispose()
    void storage.dispose().catch(() => undefined)
  }
  signal?.addEventListener('abort', abandon, { once: true })

  const coordinator = new TransferCoordinator(storage, browserJobLease)
  const unsubscribe = onSnapshot
    ? coordinator.subscribe((snapshot) => onSnapshot(snapshot))
    : () => undefined

  try {
    const approvalUrl = await transport.connect(
      {
        ...fixtureApp,
        id: Uint8Array.from(fixtureApp.id.match(/../g) ?? [], (byte) =>
          parseInt(byte, 16)
        ),
        serviceUrl: MOCK_ENDPOINT
      },
      { existingOnly: false }
    )
    await waitFor(harness.minted, signal)
    // The worker mints the address and the transport hands it to the app; the
    // page approves that same one, so the two cannot drift apart.
    if (harness.minted() !== approvalUrl)
      throw new Error('The approved address is not the one the app was given')
    await run.approve(approvalUrl)
    await transport.waitForApproval()
    const session = await transport.register(run.phrase)
    const writer = new SiaStorageWriter()
    await writer.initialize(session)

    const source = {
      describe: async () => ({
        adapter: 'fixture-source',
        deployment: 'https://fixture.invalid',
        principal: 'fixture-account',
        namespace: 'drive',
        root: 'root'
      }),
      getMetadata: async () => ({ ...file }),
      readFile: async () => new Blob([BYTES.slice()]).stream()
    }

    const plan = await coordinator.prepareBytes(source, writer, [file], 'root')
    if (plan.mechanism !== PlanMechanism.Bytes)
      throw new Error(
        'The coordinator planned something other than a byte copy'
      )

    return {
      plan,
      async execute() {
        if (disposed) throw new Error('This job was abandoned')
        if (executed)
          throw new Error(
            'This reviewed job was already executed; uncertain effects are not replayed'
          )
        executed = true
        await coordinator.executeBytes(plan, source, writer)
        const snapshot = coordinator.getSnapshot()
        if (!snapshot) throw new Error('The coordinator reported no snapshot')
        return snapshot
      },
      async receipt() {
        const saved = await readStoredCheckpoint(storage, plan.id)
        const objects = await run.readObjects()
        return {
          planId: plan.id,
          status:
            coordinator.getSnapshot()?.status ??
            saved?.status ??
            ExecutionStatus.Ready,
          recordVersion: saved?.version ?? null,
          items: (saved?.plan.items ?? []).map((item) => ({
            state: item.state,
            outcome: item.outcome?.kind ?? null
          })),
          objects: objects.length
        }
      },
      async close() {
        if (disposed) return
        disposed = true
        signal?.removeEventListener('abort', abandon)
        unsubscribe()
        // A transport that fails to close must not leave this harness's ledger
        // undisposed, and the first failure is the one reported.
        let failure: unknown
        try {
          await transport.close()
        } catch (error) {
          failure = error
        }
        try {
          await storage.dispose()
        } catch (error) {
          failure ??= error
        }
        if (failure) throw failure
      },
      abandon
    }
  } catch (error) {
    unsubscribe()
    abandon()
    throw error
  }
}
