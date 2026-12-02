import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    name: '@sozos/diagnostics',
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts']
  }
})
