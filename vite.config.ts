import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The React app. `npm run dev` proxies /api to the backend on 8787; the desktop app serves dist/ itself.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, host: '127.0.0.1', proxy: { '/api': 'http://127.0.0.1:8787' } },
  build: { outDir: 'dist', emptyOutDir: true },
});
