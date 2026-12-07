/// <reference types="vitest" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `base` is relative so the build works on GitHub Pages sub-paths and any static host.
export default defineConfig({
  base: './',
  build: {
    rollupOptions: {
      output: { manualChunks: { vendor: ['react', 'react-dom'] } },
    },
  },
  plugins: [react()],
  test: { environment: 'node', setupFiles: ['./scripts/test-clock.ts'], include: ['src/**/*.test.ts', 'src/**/*.test.tsx'] },
});
