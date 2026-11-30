import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'

/**
 * The app, as a host serves it.
 *
 * Every other browser check drives the dev or preview server, and neither sets a
 * content policy: `shipHeaders()` writes the policy into a build, because a hot
 * replacement socket and an inline bootstrap are what that policy refuses by
 * design. So an app that boots with no policy at all is the only thing they have
 * ever seen, and a directive that refuses something the app needs is invisible
 * there. This builds the app, serves the output with the headers the build wrote,
 * and drives that — the way a person would reach it.
 */

const appRoot = fileURLToPath(new URL('../../..', import.meta.url))
const viteBin = join(
  dirname(createRequire(import.meta.url).resolve('vite/package.json')),
  'bin/vite.js'
)

const types: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
}

/** `_headers`: a list of path patterns, each followed by that pattern's lines. */
function parseHeaders(text: string) {
  const rules: {
    pattern: string
    set: Map<string, string>
    unset: string[]
  }[] = []
  let current: (typeof rules)[number] | undefined
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (!line || line.startsWith('#')) continue
    if (!/^\s/.test(line)) {
      current = { pattern: line, set: new Map(), unset: [] }
      rules.push(current)
      continue
    }
    if (!current) continue
    const trimmed = line.trim()
    if (trimmed.startsWith('!')) {
      current.unset.push(trimmed.slice(1).trim().toLowerCase())
      continue
    }
    const at = trimmed.indexOf(':')
    if (at < 1) continue
    current.set.set(trimmed.slice(0, at).trim(), trimmed.slice(at + 1).trim())
  }
  return rules
}

function headersFor(rules: ReturnType<typeof parseHeaders>, path: string) {
  const headers = new Map<string, string>()
  for (const rule of rules) {
    const hit = rule.pattern.endsWith('/*')
      ? path.startsWith(rule.pattern.slice(0, -1))
      : rule.pattern === path
    if (!hit) continue
    for (const [name, value] of rule.set) headers.set(name, value)
    for (const name of rule.unset)
      for (const existing of [...headers.keys()])
        if (existing.toLowerCase() === name) headers.delete(existing)
  }
  return headers
}

let outDir: string
let server: Server
let origin: string
let file: ReturnType<typeof parseHeaders>

beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), 'sozos-hosted-'))
  // The build is the artefact under test, so it is made here rather than reused:
  // a stale `dist` would answer for a policy the tree no longer writes.
  execFileSync(
    process.execPath,
    [
      viteBin,
      'build',
      '--outDir',
      outDir,
      '--emptyOutDir',
      '--logLevel',
      'warn'
    ],
    { cwd: appRoot, stdio: 'pipe' }
  )
  file = parseHeaders(await readFile(join(outDir, '_headers'), 'utf8'))

  server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const path = decodeURIComponent(url.pathname)
    const target =
      path.endsWith('/') || extname(path) === ''
        ? join(outDir, 'index.html')
        : join(outDir, path)
    const served = `/${target
      .slice(outDir.length + 1)
      .split('\\')
      .join('/')}`
    let body: Buffer
    try {
      body = await readFile(target)
    } catch {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('Not found')
      return
    }
    response.writeHead(200, {
      ...Object.fromEntries(headersFor(file, served)),
      'content-type': types[extname(target)] ?? 'application/octet-stream',
      'content-length': body.byteLength
    })
    response.end(body)
  })
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('The hosted build did not get an address')
  origin = `http://127.0.0.1:${address.port}`
}, 180_000)

afterAll(async () => {
  await new Promise<void>((closed) => server.close(() => closed()))
  await rm(outDir, { recursive: true, force: true })
})

it(
  'boots under the policy it ships and compiles the WebAssembly its SDK needs',
  { timeout: 180_000 },
  async () => {
    // The server applies the file, so the document is governed by the policy the
    // build wrote and not by one this file repeats.
    const document = await fetch(`${origin}/`)
    expect(document.headers.get('content-security-policy')).toBe(
      file
        .find((rule) => rule.pattern === '/*')
        ?.set.get('Content-Security-Policy')
    )

    let browser: Browser | undefined
    try {
      browser = await chromium.launch()
      const page = await browser.newPage()
      const violations: string[] = []
      const failures: string[] = []
      await page.addInitScript(() => {
        const seen: string[] = []
        Object.assign(globalThis, { policyViolations: seen })
        globalThis.addEventListener('securitypolicyviolation', (event) => {
          seen.push(
            `${event.effectiveDirective}: ${event.blockedURI} (${event.sample})`
          )
        })
      })
      page.on('console', (message) => {
        if (message.type() === 'error') failures.push(message.text())
      })
      page.on('pageerror', (error) => failures.push(error.message))

      await page.goto(`${origin}/#/connect`)

      // The SDK's own first act is compiling a WebAssembly module, so ask this
      // document to compile one: a policy that refuses the probe refuses the SDK,
      // and the refusal names the directive that has to change.
      const refusal = await page.evaluate(async () => {
        try {
          await WebAssembly.compile(
            Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0])
          )
          return null
        } catch (error) {
          return error instanceof Error ? error.message : String(error)
        }
      })
      expect(refusal).toBeNull()

      await page.getByRole('button', { name: 'Create new access' }).click()
      // Generating the phrase runs in the worker, which is where the SDK compiles
      // its WebAssembly: the words appearing is the proof the policy allowed it.
      await page
        .getByRole('heading', { name: 'Keep your recovery words safe' })
        .waitFor({ timeout: 60_000 })

      violations.push(
        ...(await page.evaluate(
          () =>
            (globalThis as unknown as { policyViolations?: string[] })
              .policyViolations ?? []
        ))
      )

      expect(failures).toEqual([])
      expect(violations).toEqual([])
    } finally {
      await browser?.close()
    }
  }
)
