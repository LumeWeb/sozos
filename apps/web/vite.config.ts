import { fileURLToPath, URL } from 'node:url'
import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { shipHeaders } from './vite-headers'

/**
 * Google and Dropbox sign in through a popup that has to be able to talk back
 * to the window that opened it, so the app allows popups of the same origin.
 * MSAL's redirect bridge is the exception: it *is* the opener's response relay,
 * and a COOP header there would sever exactly the connection it exists to make.
 *
 * The two halves travel together: the header on every response, and none on
 * `/redirect.html`. `vite-headers.ts` owns the pair and applies it three ways —
 * in the dev server, in the preview server, and as the `_headers` file the build
 * writes, which is what a host reads. A host that ignores that file is why the
 * policy is also inlined into the document.
 */
export default defineConfig({
  // React Compiler memoizes what a component reads and returns, so a render no
  // longer depends on a person remembering every `useMemo`. The preset is React's
  // own Babel plugin: the reference implementation, and the one whose output is
  // what the compiler's documentation describes.
  plugins: [
    shipHeaders(),
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss()
  ],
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
