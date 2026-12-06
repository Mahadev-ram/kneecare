import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { defineConfig } from 'vite'

const backend = process.env.KNEECARE_PROXY_TARGET ?? 'http://127.0.0.1:8018'

export default defineConfig({
  plugins: [react(), tailwind()],
  server: { proxy: { '/api': backend } },
  preview: { proxy: { '/api': backend } },
})
