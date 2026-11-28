import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    name: '@sozos/google-drive',
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts']
  }
})
