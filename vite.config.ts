import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

// Cross-origin isolation (SharedArrayBuffer for the multi-threaded solver). GitHub Pages cannot send these headers;
// there public/coi-sw.js adds them.
const isolation = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };

// base: relative paths so the build works on GitHub Pages under /<repo>/ and locally
export default defineConfig({
  base: './',
  server: { headers: isolation },
  preview: { headers: isolation },
  plugins: [preact()],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
  optimizeDeps: { exclude: ['occt-import-js'] },
});
