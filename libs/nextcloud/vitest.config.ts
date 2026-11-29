import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    name: '@sozos/nextcloud',
    // WebDAV listings are parsed with DOMParser, so this is a browser-shaped suite.
    environment: 'jsdom',
    include: ['src/__tests__/**/*.test.ts']
  }
})
