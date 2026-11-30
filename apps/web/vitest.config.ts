import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

// The Sia mock answers `fetch` through a service worker, and MSW keeps that
// worker's script inside its own package: the page asks for the path, so the
// browser server answers it. Nothing is written into `public/`.
const mockServiceWorker = readFileSync(
  createRequire(import.meta.url).resolve('msw/mockServiceWorker.js'),
  'utf8'
)

const serveMockServiceWorker = {
  name: 'serve-mock-service-worker',
  configureServer(server: {
    middlewares: {
      use(
        handler: (
          request: { url?: string },
          response: {
            setHeader(name: string, value: string): void
            end(body: string): void
          },
          next: () => void
        ) => void
      ): void
    }
  }) {
    server.middlewares.use((request, response, next) => {
      if (request.url?.split('?')[0] !== '/mockServiceWorker.js') return next()
      response.setHeader('content-type', 'text/javascript')
      response.end(mockServiceWorker)
    })
  }
}

// Two projects, because a component needs a browser and a function does not.
//
// A `.test.ts` file is arithmetic, parsing and policy: it runs in Node, where the
// suite is fast and nothing has to be rendered. A `.test.tsx` file needs a browser
// — it renders a component, or it reads storage a browser owns — and it runs in
// Chromium through Playwright, because a real browser is what the app is for:
// layout, focus, pointer and animation are the things under test, and a simulated
// DOM answers none of them.
export default defineConfig({
  plugins: [tailwindcss(), serveMockServiceWorker],
  // `/mock` and `/msw` share one runtime registry. A pre-bundled copy per entry
  // would hand the endpoint a mock it has never seen, so both are served as the
  // package ships them and the graph keeps one registry.
  optimizeDeps: { exclude: ['@lumeweb/sia-testing'] },
  // The browser suite drives the providers, so the ids a real build takes from
  // the environment are given here. Without one a card refuses its drive and
  // names the missing variable, which is right in a build and useless in a test.
  define: {
    'import.meta.env.VITE_GOOGLE_CLIENT_ID': JSON.stringify(
      'synthetic-google-client'
    ),
    'import.meta.env.VITE_DROPBOX_CLIENT_ID': JSON.stringify(
      'synthetic-dropbox-client'
    ),
    'import.meta.env.VITE_ONEDRIVE_CLIENT_ID': JSON.stringify(
      'synthetic-onedrive-client'
    )
  },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) }
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: '@sozos/web',
          include: ['src/__tests__/**/*.test.ts']
        }
      },
      {
        extends: true,
        test: {
          name: '@sozos/web (browser)',
          include: ['src/__tests__/**/*.test.tsx'],
          // Each worker drives a real Chromium page: past four, the presses wait on
          // a browser that has no time to answer, and the wait is read as a bug.
          maxWorkers: 4,
          // Its own group: a project with fewer workers cannot share a group with
          // the Node projects, and the browsers are the reason for the limit.
          sequence: { groupOrder: 1 },
          setupFiles: ['./src/__tests__/test-utils/browser-setup.ts'],
          browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            instances: [{ browser: 'chromium' }]
          }
        }
      }
    ]
  }
})
