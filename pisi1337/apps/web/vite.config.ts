import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // MapLibre ships its own web worker next to its main file; pre-bundling would separate them.
  optimizeDeps: { exclude: ['maplibre-gl'] },
});
