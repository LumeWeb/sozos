import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { playwright } from '@vitest/browser-playwright'
import babel from '@rolldown/plugin-babel'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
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
/** Every spec that drives the whole app, one browser page each. */
const wholeAppSpecs = readdirSync(
  new URL('./src/__tests__/browser', import.meta.url)
).filter((name) => name.endsWith('.test.tsx'))

export default defineConfig({
  // The compiler runs here too: a component whose render depends on a fresh object
  // per call is memoized in the build, and a suite that rendered uncompiled source
  // would pass over exactly the regression the compiler introduces.
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
    serveMockServiceWorker
  ],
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
          exclude: [
            ...wholeAppSpecs.map((name) => `src/__tests__/browser/${name}`)
          ],
          // One worker drives one real Chromium page at a time. At four, a run left
          // 39 of 47 files waiting past the 60-second iframe timeout; at two, the
          // heaviest spec took the machine past its memory and 45 files never ran.
          // One finishes all 47 in 21 seconds, which is 6 more than two did.
          maxWorkers: 1,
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
      },
      // A spec that drives the whole app loads it, the Sia mock and a service worker
      // into one page, and a page answers to one service-worker client: a second
      // file in the same page that starts its own worker is unanswered, and its
      // fetches reach the network. Each of these gets a page of its own.
      ...wholeAppSpecs.map((name) => ({
        extends: true as const,
        test: {
          name: `@sozos/web (browser: ${name.replace(/\.test\.tsx$/, '')})`,
          include: [`src/__tests__/browser/${name}`],
          maxWorkers: 1,
          sequence: { groupOrder: 2 },
          setupFiles: ['./src/__tests__/test-utils/browser-setup.ts'],
          browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            instances: [{ browser: 'chromium' as const }]
          }
        }
      }))
    ]
  }
})
