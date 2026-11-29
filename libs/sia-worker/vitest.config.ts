import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    name: '@sozos/sia-worker',
    // The worker owns WASM handles and streams; there is no DOM here.
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts']
  }
})
