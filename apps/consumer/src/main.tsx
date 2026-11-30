import { createRoot } from 'react-dom/client'
import { App } from './App'
import './style.css'

// No StrictMode: the dev double-mount fires the pagehide-style cleanup in the
// middle of a preparation and cuts the live connection. A harness does not need it.
createRoot(document.getElementById('root')!).render(<App />)
