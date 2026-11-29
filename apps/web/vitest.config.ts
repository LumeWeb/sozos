import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

// Two projects, because a component needs a browser and a function does not.
//
// A `.test.ts` file is arithmetic, parsing and policy: it runs in Node, where the
// suite is fast and nothing has to be rendered. A `.test.tsx` file needs a browser
// — it renders a component, or it reads storage a browser owns — and it runs in
// Chromium through Playwright, because a real browser is what the app is for:
// layout, focus, pointer and animation are the things under test, and a simulated
// DOM answers none of them.
export default defineConfig({
  plugins: [tailwindcss()],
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
