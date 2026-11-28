import { defineConfig } from 'vitest/config'

// Every project brings its own config so `pnpm --filter <pkg> test` and the
// whole-repo run use the same include and environment, with no second list to
// keep in step.
export default defineConfig({
  test: {
    projects: ['libs/*/vitest.config.ts', 'apps/*/vitest.config.ts']
  }
})
