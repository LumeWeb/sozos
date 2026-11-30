import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'
import { serveMockServiceWorker } from './msw-worker-plugin'

// One project: everything here needs a browser. The worker Threads, Web Locks,
// streams and the writer's own crypto are the browser's, and a simulated DOM
// answers none of them.
export default defineConfig({
  plugins: [serveMockServiceWorker()],
  test: {
    name: '@sozos/consumer',
    include: ['src/**/*.test.tsx', 'src/**/*.test.ts'],
    // One page at a time: a browser page answers to one service-worker client,
    // and every case here owns the mock it registered.
    maxWorkers: 1,
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      instances: [{ browser: 'chromium' }]
    }
  }
})
