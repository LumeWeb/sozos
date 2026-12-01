import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { serveMockServiceWorker } from './msw-worker-plugin'

// A harness, not a deployment: one page, one render, and the mock storage service
// running in it.
export default defineConfig({
  plugins: [react(), serveMockServiceWorker()],
  server: { host: '127.0.0.1', port: 45188, strictPort: true }
})
