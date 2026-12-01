import {
  configureDiagnostics,
  resolveSpec,
  storedSpec
} from '@sozos/diagnostics'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './style.css'

// The harness drives the published packages on one screen, so it shows what a
// person would see there: the same spec grammar, resolved the same way.
const { spec } = resolveSpec({
  search: window.location.search,
  stored: storedSpec(),
  fallback: import.meta.env.DEV ? 'debug' : 'warning'
})
configureDiagnostics({ spec })

// No StrictMode: the dev double-mount fires the pagehide-style cleanup in the
// middle of a preparation and cuts the live connection. A harness does not need it.
createRoot(document.getElementById('root')!).render(<App />)
