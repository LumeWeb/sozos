import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    name: '@sozos/dropbox',
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts']
  }
})
