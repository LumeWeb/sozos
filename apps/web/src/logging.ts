import { getLogger } from '@logtape/logtape'

/**
 * The failures no `try` in this app will ever see.
 *
 * Three things reach a browser and nowhere else: a resource that failed, a promise
 * nobody caught, and a violation of the policy the build ships. The last one is the
 * one that costs an afternoon — a blocked `wasm-unsafe-eval` kills the worker and the
 * screen says "Preparation failed" fifteen seconds later with nothing in between.
 *
 * Kept as an object of handlers so a test can call them with a plain shape; the
 * wiring below is the only part that needs a browser.
 */
export function failureHandlers() {
  const log = getLogger(['sozos', 'app'])
  return {
    error(event: { message?: string; filename?: string; lineno?: number }) {
      log.error('{message}', {
        message: event.message ?? 'a resource failed',
        ...(event.filename
          ? { source: `${event.filename}:${event.lineno ?? 0}` }
          : {})
      })
    },
    rejection(event: { reason?: unknown }) {
      const reason = event.reason
      log.error('unhandled rejection: {reason}', {
        reason:
          reason instanceof Error
            ? `${reason.name}: ${reason.message}`
            : String(reason)
      })
    },
    policy(event: {
      effectiveDirective?: string
      violatedDirective?: string
      blockedURI?: string
    }) {
      log.error('CSP blocked {uri}', {
        directive:
          event.effectiveDirective ?? event.violatedDirective ?? 'unknown',
        uri: event.blockedURI ?? ''
      })
    }
  }
}

/** Installs the handlers for the life of the page. */
export function reportBrowserFailures(): void {
  const handlers = failureHandlers()
  globalThis.addEventListener?.('error', (event) =>
    handlers.error(event as unknown as { message?: string })
  )
  globalThis.addEventListener?.('unhandledrejection', (event) =>
    handlers.rejection(event as unknown as { reason?: unknown })
  )
  globalThis.addEventListener?.('securitypolicyviolation', (event) =>
    handlers.policy(
      event as unknown as {
        effectiveDirective?: string
        blockedURI?: string
      }
    )
  )
}
