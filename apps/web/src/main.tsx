import {
  configureDiagnostics,
  resolveSpec,
  STORAGE_KEY
} from '@sozos/diagnostics'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import App from '@/App'
import { AppErrorBoundary } from '@/components/AppErrorBoundary'
import { ThemeProvider } from '@/context/ThemeProvider'
import { TooltipProvider } from '@/components/ui/tooltip'
import '@/index.css'

const root = document.getElementById('root')
if (!root) throw new Error('index.html is missing the #root element')

/**
 * The one place logging is turned on, before anything is mounted.
 *
 * A query string is how somebody is asked to reproduce a problem and the least
 * durable place to keep the answer, so what it asks for is written down: the hash
 * router rewrites the fragment on the first navigation, and a gateway may drop the
 * search entirely. A browser that refuses storage still gets a logger, it just
 * does not get a remembered one.
 */
const stored = (): string | null => {
  try {
    return window.localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}
const { spec, remember } = resolveSpec({
  search: window.location.search,
  stored: stored(),
  fallback: import.meta.env.DEV ? 'debug' : 'warning'
})
if (remember)
  try {
    window.localStorage.setItem(STORAGE_KEY, spec)
  } catch {
    /* a browser with no storage keeps the spec for this page only */
  }
configureDiagnostics({ spec })

// Hash routing, because the built app is served as one static file with no
// rewrite rule behind it: a refresh on a wizard step has to reach the same
// screen, and the host has no 404 page to fall back to.
function mount(element: HTMLElement) {
  createRoot(element).render(
    <StrictMode>
      <ThemeProvider>
        <TooltipProvider>
          <AppErrorBoundary>
            <HashRouter>
              <App />
            </HashRouter>
          </AppErrorBoundary>
        </TooltipProvider>
      </ThemeProvider>
    </StrictMode>
  )
}

// A copy of this app on an IPFS gateway is handed no headers of its own, so the
// policy in `<head>` is the whole policy — and a `<meta>` cannot carry
// `frame-ancestors`. This page therefore says no to being framed by rendering
// nothing a frame could be made to press. The app itself is never framed: the one
// page here that is, is the OneDrive bridge.
if (window.self !== window.top) {
  root.textContent = 'Sozos runs in its own tab. Open it directly to continue.'
} else {
  mount(root)
}
