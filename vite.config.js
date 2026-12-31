import { defineConfig } from 'vite';

// Offline, loopback-only build for PDFReader.
// PDF.js is bundled locally (including its worker as an ES module); nothing is
// fetched from a CDN at runtime.
export default defineConfig({
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    esbuildOptions: {
      target: 'es2022',
    },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2500,
  },
});
