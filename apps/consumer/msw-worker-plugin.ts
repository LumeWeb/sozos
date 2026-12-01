import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { Connect, Plugin } from 'vite'

// The storage fixture answers `fetch` through a service worker, and MSW keeps that
// worker's script inside its own package: the page asks for the path, so the server
// answers it and nothing is written into `public/`. A worker's own fetch is served
// by the same client as the page's, which is why the script has to be here.
//
// Three servers read the same script: `dev`, `preview` and whatever serves the
// build. A worker script that only the dev server answers is a page that works in
// development and registers nothing anywhere else.
const script = readFileSync(
  createRequire(import.meta.url).resolve('msw/mockServiceWorker.js'),
  'utf8'
)

const path = '/mockServiceWorker.js'

function answer(middlewares: Connect.Server) {
  middlewares.use((request, response, next) => {
    if (request.url?.split('?')[0] !== path) return next()
    response.setHeader('content-type', 'text/javascript')
    response.end(script)
  })
}

export function serveMockServiceWorker(): Plugin {
  return {
    name: 'serve-mock-service-worker',
    configureServer: (server) => answer(server.middlewares),
    configurePreviewServer: (server) => answer(server.middlewares),
    // The build carries it as an asset: the page asks for one path, and every way
    // of serving the output finds the script at that path.
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: path.slice(1), source: script })
    }
  }
}
