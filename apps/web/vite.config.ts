import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { themeInitPlugin } from './vite-theme-init'

/**
 * Google and Dropbox sign in through a popup that has to be able to talk back
 * to the window that opened it, so the app allows popups of the same origin.
 * MSAL's redirect bridge is the exception: it *is* the opener's response relay,
 * and a COOP header there would sever exactly the connection it exists to make.
 */
function popupCoop(): {
  name: string
  configureServer(server: {
    middlewares: {
      use(
        handler: (
          req: { url?: string },
          res: { setHeader(name: string, value: string): void },
          next: () => void
        ) => void
      ): void
    }
  }): void
} {
  return {
    name: 'sozos-popup-coop',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (
          new URL(req.url ?? '/', 'http://localhost').pathname !==
          '/redirect.html'
        )
          res.setHeader(
            'Cross-Origin-Opener-Policy',
            'same-origin-allow-popups'
          )
        next()
      })
    }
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
