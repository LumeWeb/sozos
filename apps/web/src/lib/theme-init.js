/**
 * The theme's first paint — and the only implementation of the decision.
 *
 * This file is written as a plain IIFE with no imports and no exports so it is
 * valid in both places it has to be:
 *
 * 1. inlined into `<head>` as a classic script, before the stylesheet paints,
 *    which is the only way to avoid a white flash for a dark-mode visitor;
 * 2. imported by `theme.ts`, which is how the provider resolves the same
 *    question later.
 *
 * `vite-theme-init.ts` inlines this exact text at build time, so the decision a
 * first paint makes and the decision a click makes cannot drift apart: they are
 * the same function.
 */
;(function (global) {
  const KEY = 'sozos:theme'

  /** An explicit choice wins; otherwise the machine decides. */
  function decide(stored, machinePrefersDark) {
    if (stored === 'dark') return 'dark'
    if (stored === 'light') return 'light'
    return machinePrefersDark ? 'dark' : 'light'
  }

  /** Storage that refuses us is no choice, not a failure. */
  function readStored() {
    try {
      return global.localStorage ? global.localStorage.getItem(KEY) : null
    } catch {
      return null
    }
  }

  /** Remember the choice; a refused write costs the memory, not the click. */
  function store(choice) {
    try {
      if (global.localStorage) global.localStorage.setItem(KEY, choice)
    } catch {
      // Deliberately silent: the theme still applies to this visit.
    }
  }

  function prefersDark() {
    try {
      return typeof global.matchMedia === 'function'
        ? global.matchMedia('(prefers-color-scheme: dark)').matches
        : false
    } catch {
      return false
    }
  }

  /** `.dark` on <html> is the interface: index.css, and every `dark:` utility. */
  function apply(theme) {
    if (global.document && global.document.documentElement)
      global.document.documentElement.classList.toggle('dark', theme === 'dark')
  }

  global.SozosTheme = {
    key: KEY,
    decide: decide,
    readStored: readStored,
    store: store,
    prefersDark: prefersDark,
    apply: apply
  }

  apply(decide(readStored(), prefersDark()))
})(globalThis)
