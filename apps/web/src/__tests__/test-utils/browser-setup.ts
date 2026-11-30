import { afterEach } from 'vitest'
import '@/index.css'

// One browser origin serves every test file, so storage outlives a file the way it
// outlives a visit: a theme choice or a saved import written by one test is still
// there for the next. Each test starts from an empty browser.
afterEach(async () => {
  localStorage.clear()
  sessionStorage.clear()
  const databases = (await indexedDB.databases?.()) ?? []
  for (const { name } of databases) if (name) indexedDB.deleteDatabase(name)
})

import '@/index.css'

/**
 * What a browser needs told before a component test renders.
 *
 * Chromium already has everything a simulated DOM had to be given: storage, a
 * media query list, a resize observer and real animations. The one thing it must be
 * told is that those animations settle at once, because Base UI waits for a
 * transition to finish before it removes a closing dialog, and a test that reads the
 * document after a press should not race a fade.
 */
Object.defineProperty(globalThis, 'BASE_UI_ANIMATIONS_DISABLED', {
  configurable: true,
  writable: true,
  value: true
})

// React trusts an act(...) only while the page declares itself a test
// environment. The adapter toggles that declaration around its own act calls
// and resets it to false afterwards, so a spec that imports act from react
// directly would find the declaration gone. A getter keeps it for the whole-file;
// the setter swallows the adapter's resets instead of throwing in strict mode.
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  get: () => true,
  set: () => {}
})
