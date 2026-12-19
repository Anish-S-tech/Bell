import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

/** Every backend route prefix. In development Vite forwards these to the API on :3000. */
const API_PREFIXES = [
  '/health', '/auth', '/campuses', '/runs', '/pickup-points', '/me', '/orders', '/share-links', '/collect',
  '/last-bite', '/payments', '/kitchen', '/rider', '/desk', '/admin', '/reports', '/ops', '/integration', '/mcp',
];
/** The assistant sign-in (OAuth) is the API's own page, so a page load must reach it too. */
const OAUTH = ['/register', '/authorize', '/token', '/oauth'];
const target = process.env.API_URL ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Only API calls (JSON) go to the backend; page loads of the same paths stay with the SPA.
    proxy: Object.fromEntries([...OAUTH.map((p): [string, object] => [p, { target, changeOrigin: true }]), ...API_PREFIXES.map((p): [string, object] => [p, {
      target,
      changeOrigin: true,
      bypass: (req: { headers: { accept?: string } }) => (req.headers.accept?.includes('text/html') ? '/index.html' : undefined),
    }])]),
  },
  build: {
    outDir: 'dist', sourcemap: true, chunkSizeWarningLimit: 700,
    rollupOptions: {
      // The app, plus a host-app preview that mounts Bell as a tab through /sdk/bell-tab.js.
      input: { main: resolve(root, 'index.html'), 'host-preview': resolve(root, 'host-preview.html') },
    },
  },
});
