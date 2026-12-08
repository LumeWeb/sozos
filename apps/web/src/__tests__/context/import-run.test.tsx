import { act } from '@/__tests__/test-utils/act'
import { describe, expect, it } from 'vitest'
import { PlanMechanism, Placement } from '@sozos/contracts'
import type { ByteTransferPlan, TransferProgress } from '@sozos/contracts'
import { ImportRunProvider, useImportRun } from '@/context/migration/import-run'
import { NO_REPORT } from '@/context/migration/run'
import type { RunReport } from '@/context/migration/run'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

const PLAN: ByteTransferPlan = {
  id: 'job-1',
  items: [],
  itemCount: 3,
  totalSize: 3072,
  createdAt: 1,
  updatedAt: 1,
  mechanism: PlanMechanism.Bytes,
  placement: Placement.PreservePath,
  source: {
    adapter: 'synthetic',
    deployment: 'https://fixture.invalid',
    principal: 'account',
    namespace: 'drive',
    root: 'root'
  },
  destination: {
    adapter: 'sia-storage',
    deployment: 'https://fixture.invalid',
    principal: 'account',
    namespace: 'drive',
    root: 'root'
  }
}

const REPORT: TransferProgress = {
  pendingCount: 1,
  unknownCount: 0,
  completedCount: 2,
  failedCount: 0,
  skippedCount: 0,
  bytesTransferred: 2048,
  totalBytes: 3072,
  transferRate: 1024
}

/**
 * The report registry, as the run slice hands it over: subscribing replays the
 * last report, which is what a screen mounted mid-run relies on.
 */
function registry() {
  const listeners = new Set<(report: RunReport) => void>()
  let last: RunReport = NO_REPORT
  return {
    subscribe: (listener: (report: RunReport) => void) => {
      listeners.add(listener)
      listener(last)
      return () => {
        listeners.delete(listener)
      }
    },
    publish: (report: RunReport) => {
      last = report
      for (const listener of listeners) listener(report)
    }
  }
}

function Probe({ renders }: { renders?: { count: number } }) {
  const { progress, migrationPlan, measured } = useImportRun()
  if (renders) renders.count++
  return (
    <p>
      {migrationPlan?.id ?? 'no plan'}|{progress?.completedCount ?? 'no report'}
      {measured ? '|report to hand over' : ''}
    </p>
  )
}

describe('the copy reporting to a screen that watches it', async () => {
  it('shows the reviewed plan until the copy reports, then the reported one', async () => {
    const runs = registry()
    await render(
      <ImportRunProvider subscribe={runs.subscribe} reviewedPlan={PLAN}>
        <Probe />
      </ImportRunProvider>
    )
    await expect.element(page.getByText('job-1|no report')).toBeVisible()
    act(() => {
      runs.publish({
        progress: REPORT,
        plan: { ...PLAN, id: 'job-1' },
        measured: false
      })
    })
    await expect.element(page.getByText('job-1|2')).toBeVisible()
  })

  it('renders for a report and for nothing else', async () => {
    const runs = registry()
    const renders = { count: 0 }
    await render(
      <ImportRunProvider subscribe={runs.subscribe} reviewedPlan={PLAN}>
        <Probe renders={renders} />
      </ImportRunProvider>
    )
    const settled = renders.count
    act(() => {
      runs.publish({ progress: REPORT, plan: PLAN, measured: false })
    })
    expect(renders.count).toBeGreaterThan(settled)
    const reported = renders.count
    act(() => {
      // A report is a fresh value each time the copy hands one over, even when the
      // numbers have not moved.
      runs.publish({ progress: { ...REPORT }, plan: PLAN, measured: false })
    })
    // A second report of the same numbers is still a report: it arrives from the
    // copy, and this provider does not decide whether the copy had news.
    expect(renders.count).toBeGreaterThan(reported)
  })

  it('spends a finished copy’s counts when the review moves to another plan', async () => {
    const runs = registry()
    const view = await render(
      <ImportRunProvider subscribe={runs.subscribe} reviewedPlan={PLAN}>
        <Probe />
      </ImportRunProvider>
    )
    act(() => {
      runs.publish({ progress: REPORT, plan: PLAN, measured: false })
    })
    await expect.element(page.getByText('job-1|2')).toBeVisible()
    // The person changes the selection, so a second plan is prepared while the
    // first job's report is still the last thing the copy said.
    await act(async () => {
      await view.rerender(
        <ImportRunProvider
          subscribe={runs.subscribe}
          reviewedPlan={{ ...PLAN, id: 'job-2', itemCount: 9 }}
        >
          <Probe />
        </ImportRunProvider>
      )
    })
    // The counts belong to the plan they were reported for; the frame reads this
    // pair and nothing else.
    await expect.element(page.getByText('job-2|no report')).toBeVisible()
  })

  it('starts a screen mounted mid-run from the last report', async () => {
    const runs = registry()
    const first = await render(
      <ImportRunProvider subscribe={runs.subscribe} reviewedPlan={PLAN}>
        <Probe />
      </ImportRunProvider>
    )
    act(() => {
      runs.publish({ progress: REPORT, plan: PLAN, measured: false })
    })
    await first.unmount()
    await render(
      <ImportRunProvider subscribe={runs.subscribe} reviewedPlan={PLAN}>
        <Probe />
      </ImportRunProvider>
    )
    await expect.element(page.getByText('job-1|2')).toBeVisible()
  })
})

/**
 * The screen is offered the report from what the run published, so the offer is a
 * value React re-renders for rather than a question asked of the measurement module
 * during a render.
 */
it('carries whether the run left a report to hand over', async () => {
  const runs = registry()
  await render(
    <ImportRunProvider subscribe={runs.subscribe} reviewedPlan={PLAN}>
      <Probe />
    </ImportRunProvider>
  )
  await expect.element(page.getByText('job-1|no report')).toBeVisible()
  act(() => {
    runs.publish({ progress: REPORT, plan: PLAN, measured: false })
  })
  await expect.element(page.getByText('job-1|2')).toBeVisible()
  act(() => {
    runs.publish({ progress: REPORT, plan: PLAN, measured: true })
  })
  await expect
    .element(page.getByText('job-1|2|report to hand over'))
    .toBeVisible()
})
