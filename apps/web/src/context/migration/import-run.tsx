import { createContext, useContext, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { ByteTransferPlan, TransferProgress } from '@sozos/contracts'
import { NO_REPORT } from './run'
import type { RunReport } from './run'

/** What a screen watching a copy reads: its progress, and the plan it holds. */
export interface ImportRunValue {
  progress: TransferProgress | null
  /**
   * The plan as the copy reports it. Before the first report this is the plan
   * that was reviewed, so the screen has something to show while it waits.
   */
  migrationPlan: ByteTransferPlan | null
}

const ImportRunContext = createContext<ImportRunValue | null>(null)

/**
 * The copy's own reports, kept beside the connections rather than with them.
 *
 * A copy reports several times a second, and the screens that tell the person
 * how it is going are the only ones that read a report. Keeping the report out
 * of the provider means a report reaches those screens and nothing else: the
 * connections, the selection and the saved list do not re-render because a file
 * moved.
 */
export function ImportRunProvider({
  subscribe,
  reviewedPlan,
  children
}: {
  subscribe: (listener: (report: RunReport) => void) => () => void
  reviewedPlan: ByteTransferPlan | null
  children: ReactNode
}) {
  const [report, setReport] = useState<RunReport>(NO_REPORT)
  // The subscription replays the last report, so a screen mounted mid-run starts
  // from where the copy actually is.
  useEffect(() => subscribe(setReport), [subscribe])
  return (
    <ImportRunContext.Provider
      value={{
        progress: report.progress,
        migrationPlan: report.plan ?? reviewedPlan
      }}
    >
      {children}
    </ImportRunContext.Provider>
  )
}

export function useImportRun(): ImportRunValue {
  const context = useContext(ImportRunContext)
  if (!context)
    throw new Error('useImportRun must be used within MigrationProvider')
  return context
}
