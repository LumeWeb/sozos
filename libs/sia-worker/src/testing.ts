/**
 * The worker factory a harness substitutes for the real one.
 *
 * A browser check cannot mint a real Sia app key, so it swaps this worker in and
 * drives the app's own transport against synthetic objects.
 */
export { createWorkerApi } from './__tests__/test-utils/controlled-factory'
// A synthetic access adapter has to answer the one question the real one would:
// is this phrase valid. Re-exported, so the harness cannot drift from the
// adapter's own answer.
export { PhraseValidation } from './__tests__/test-utils/access'
// The production validator is the only thing that can say whether a phrase the
// browser generated is really usable, so a check imports it.
export { validateProductionPhrase } from './__tests__/test-utils/native'
// The addressed worker builds its sessions over the same binding the app does,
// so a check can keep two sessions valid across one worker without restating how
// a session is made.
export { createSiaPackedWriter } from './binding'
