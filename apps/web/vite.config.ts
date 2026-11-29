import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Connect, type Plugin } from 'vite'
import { themeInitPlugin } from './vite-theme-init'

/**
 * Google and Dropbox sign in through a popup that has to be able to talk back
 * to the window that opened it, so the app allows popups of the same origin.
 * MSAL's redirect bridge is the exception: it *is* the opener's response relay,
 * and a COOP header there would sever exactly the connection it exists to make.
 *
 * The two halves travel together: the header on every response, and none on
 * `/redirect.html`. They are served here by both the dev and the preview server,
 * so the built output is checked against the same policy; whatever serves `dist`
 * in production has to send the same pair, because a header this server adds is
 * not in the files it wrote.
 */
function servePopupCoop(middlewares: Connect.Server) {
  middlewares.use((req, res, next) => {
    if (
      new URL(req.url ?? '/', 'http://localhost').pathname !== '/redirect.html'
    )
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups')
    next()
  })
}

function popupCoop(): Plugin {
  return {
    name: 'sozos-popup-coop',
    configureServer: (server) => servePopupCoop(server.middlewares),
    configurePreviewServer: (server) => servePopupCoop(server.middlewares)
  }
}

export default defineConfig({
  plugins: [themeInitPlugin(), popupCoop(), react(), tailwindcss()],
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        // The bridge is served beside the app and publishes nothing of its own.
        redirect: fileURLToPath(new URL('./redirect.html', import.meta.url))
      }
    }
  },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) }
  },
  // Bind the loopback IPv4 explicitly: "localhost" alone can land on ::1 and
  // leave a 127.0.0.1 health probe waiting on a server that is already up.
  server: { host: '127.0.0.1', port: 5199, strictPort: true }
})
