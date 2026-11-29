import { fileURLToPath } from 'node:url'
import type { StorybookConfig } from '@storybook/react-vite'

/**
 * Stories are the screens and the decisions inside them, so the config is the
 * app's own Vite setup plus one alias.
 *
 * `unstorage`'s Node drivers are imported by the storage module at build time
 * and never run in a browser; left alone, Rollup follows the `node:fs` import
 * and Storybook fails on a driver no story uses.
 */
const config: StorybookConfig = {
  stories: ['../src/**/*.stories.@(ts|tsx)'],
  addons: [],
  framework: '@storybook/react-vite',
  async viteFinal(viteConfig) {
    const existing = viteConfig.resolve?.alias
    const aliases = Array.isArray(existing)
      ? existing
      : Object.entries(existing ?? {}).map(([find, replacement]) => ({
          find,
          replacement
        }))
    return {
      ...viteConfig,
      build: {
        ...viteConfig.build,
        rollupOptions: {
          ...viteConfig.build?.rollupOptions,
          external: [/^unstorage\/drivers\/(fs|utils\/node-fs)$/]
        }
      },
      resolve: {
        ...viteConfig.resolve,
        alias: [
          {
            find: '@',
            // A `file:` URL's `pathname` is percent-encoded and keeps the drive
            // letter, so it is not a path any resolver matches.
            replacement: fileURLToPath(new URL('../src', import.meta.url))
          },
          ...aliases
        ]
      }
    }
  }
}

export default config
