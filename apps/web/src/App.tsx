import { Route, Routes } from 'react-router-dom'
import { Page, PageColumn } from '@/components/layout/Page'

/**
 * The routes this build answers.
 *
 * Every path resolves to the page frame, which is the shell the wizard's screens
 * arrive in: a screen claims its own path when it lands, and the catch-all keeps a
 * bookmark or a typed address from reaching a blank document.
 */
export default function App() {
  return (
    <Routes>
      <Route
        path="*"
        element={
          <Page>
            <PageColumn>
              <h1 className="m-0 font-heading text-subtitle leading-display font-normal tracking-title">
                Sozos
              </h1>
              <p className="m-0 text-xs leading-body text-ink-medium">
                Copy files from your cloud drive to Sia.
              </p>
            </PageColumn>
          </Page>
        }
      />
    </Routes>
  )
}
