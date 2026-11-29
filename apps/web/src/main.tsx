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

// Hash routing, because the built app is served as one static file with no
// rewrite rule behind it: a refresh on a wizard step has to reach the same
// screen, and the host has no 404 page to fall back to.
createRoot(root).render(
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
