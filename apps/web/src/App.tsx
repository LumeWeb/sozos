import { Navigate, Route, Routes } from 'react-router-dom'
import { MigrationProvider } from '@/context'
import { LeaveTransferProvider } from '@/components/layout/LeaveTransferGuard'
import { WizardLayout } from '@/components/layout/WizardLayout'
import { ConnectSetup } from '@/components/steps/ConnectSetup'
import { SelectFiles } from '@/components/steps/select-files/SelectFiles'
import { SavedImports } from '@/components/steps/SavedImports'
import { TransferProgress } from '@/components/steps/transfer/TransferProgress'
import { Welcome } from '@/components/steps/Welcome'
import { PhaseGuard } from '@/components/layout/PhaseGuard'
import { OAuthCallback } from '@/components/OAuthCallback'
import { registerAllPlugins } from '@/plugins'

registerAllPlugins()

/**
 * The routes this build has a screen for: the welcome screen, the setup screen where
 * both connections are made, the picker, and the run that reports each copy.
 *
 * The three that show a drive's contents are wrapped in `PhaseGuard`, which
 * answers whether a URL may be shown. Every other wizard path still resolves: a
 * bookmark, a saved link or a typed address goes to the screen the current phase
 * owns.
 */
export default function App() {
  const query = new URLSearchParams(window.location.search)
  // OAuth redirect URIs cannot contain fragments, so the callback is identified
  // by its query at the origin and answered before any wizard storage opens.
  if (query.has('state') || query.has('code') || query.has('error')) {
    const state = query.get('state')
    const provider = state?.startsWith('dropbox.') ? 'dropbox' : null
    return <OAuthCallback provider={provider} />
  }
  return (
    <MigrationProvider>
      <LeaveTransferProvider>
        <Routes>
          <Route element={<WizardLayout />}>
            <Route index element={<Welcome />} />
            <Route path="/connect" element={<ConnectSetup />} />
            {/* Both old setup URLs are the one screen now, as in the prototype. */}
            <Route
              path="/connect-source"
              element={<Navigate to="/connect" replace />}
            />
            <Route
              path="/connect-destination"
              element={<Navigate to="/connect" replace />}
            />
            <Route
              path="/select-files"
              element={
                <PhaseGuard route="files">
                  <SelectFiles />
                </PhaseGuard>
              }
            />
            {/* The review is the picker's pause, opened over the same screen, so
                it needs the picker's permission and no other. */}
            <Route
              path="/review"
              element={
                <PhaseGuard route="files">
                  <SelectFiles reviewOnMount />
                </PhaseGuard>
              }
            />
            {/* The status screen that reports each copy, and the leave guard's
                only subject. */}
            <Route
              path="/transfer"
              element={
                <PhaseGuard route="transfer">
                  <TransferProgress />
                </PhaseGuard>
              }
            />
            {/* What this browser still owes: unfinished imports and previews. */}
            <Route path="/saved-imports" element={<SavedImports />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </LeaveTransferProvider>
    </MigrationProvider>
  )
}
