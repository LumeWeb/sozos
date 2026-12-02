/**
 * What the servers that serve this app send with it.
 *
 * One rule holds here now: no cross-origin opener policy. A provider's window is
 * cross-origin, and under COOP its `closed` reads as false forever, so a sign-in
 * library watching that read cannot tell a closed window from an open one. Both
 * servers and the built output have to agree, because a policy present in one
 * and absent in the other is a sign-in that works in development only.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createServer,
  preview,
  type PreviewServer,
  type ViteDevServer
} from 'vite'
import { afterAll, beforeAll, expect, it } from 'vitest'

const appRoot = fileURLToPath(new URL('../../..', import.meta.url))
const config = fileURLToPath(
  new URL('../../../vite.config.ts', import.meta.url)
)

let dev: ViteDevServer
let built: PreviewServer
let site: string
let devBase: string
let previewBase: string

beforeAll(async () => {
  dev = await createServer({ root: appRoot, server: { port: 0 } })
  await dev.listen()
  devBase = dev.resolvedUrls!.local[0]!

  // The build is served by the preview server. A two-page site stands in for
  // `dist`: the preview server needs files to serve, not the app's own build, and
  // reading the same two URLs off it is what keeps the built output from
  // disagreeing with the servers about the headers.
  site = await mkdtemp(join(tmpdir(), 'sozos-preview-'))
  await mkdir(join(site, 'dist'))
  await Promise.all(
    ['index.html', 'redirect.html'].map((page) =>
      writeFile(join(site, 'dist', page), '<!doctype html><title>sozos</title>')
    )
  )
  built = await preview({
    configFile: config,
    root: site,
    preview: { host: '127.0.0.1', port: 0 }
  })
  previewBase = built.resolvedUrls!.local[0]!
}, 120_000)

afterAll(async () => {
  await dev?.close()
  await built?.close()
  if (site) await rm(site, { recursive: true, force: true })
})

async function read(base: string, path: string): Promise<Response> {
  const response = await fetch(new URL(path, base))
  // A 404 or 500 has whatever headers the error path sets, and would pass a
  // header check that never asked whether the page was served at all.
  expect(response.status).toBe(200)
  return response
}

async function policyOf(base: string) {
  const root = await read(base, '/')
  const bridge = await read(base, '/redirect.html')
  const policy = {
    root: root.headers.get('cross-origin-opener-policy'),
    bridge: bridge.headers.get('cross-origin-opener-policy')
  }
  await root.body?.cancel()
  await bridge.body?.cancel()
  return policy
}

it('sends no opener policy, so a drive can watch the window it opened', async () => {
  expect(await policyOf(devBase)).toEqual({ root: null, bridge: null })
})

it('sends the same from the server the built output runs on', async () => {
  expect(await policyOf(previewBase)).toEqual({ root: null, bridge: null })
})
