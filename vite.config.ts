import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

// base: relative paths so the build works on GitHub Pages under /<repo>/ and locally
export default defineConfig({
  base: './',
  plugins: [preact()],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
  optimizeDeps: { exclude: ['occt-import-js'] },
});
