import { afterAll, afterEach } from 'vitest'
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

/**
 * A spec that answers a provider through a service worker registers one for the
 * origin, outliving the iframe that started it. Left registered, it answers a page
 * that is gone and the next file's requests wait on it until the iframe timeout:
 * a run stopped at 39 of 47 files this way, each one reporting only that its
 * iframe never became ready.
 */
afterAll(async () => {
  const worker = navigator.serviceWorker
  if (!worker) return
  const registrations = await worker.getRegistrations()
  await Promise.all(
    registrations.map((registration) => registration.unregister())
  )
})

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
