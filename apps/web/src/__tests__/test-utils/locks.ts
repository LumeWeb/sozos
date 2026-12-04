/** Same-document Web Locks double for jsdom; Chromium tests cover native tab exclusion. */
export function installTestLocks() {
  const previous = Object.getOwnPropertyDescriptor(navigator, 'locks')
  const held = new Set<string>()
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      async request<T>(
        name: string,
        _options: unknown,
        body: (lock: { name: string; mode: string } | null) => Promise<T>
      ) {
        if (held.has(name)) return body(null)
        held.add(name)
        try {
          return await body({ name, mode: 'exclusive' })
        } finally {
          held.delete(name)
        }
      }
    }
  })
  return () => {
    if (previous) Object.defineProperty(navigator, 'locks', previous)
    else Reflect.deleteProperty(navigator, 'locks')
  }
}
