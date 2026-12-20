import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The browser only ever talks to our own backend. In development Vite forwards
// /api requests to the Express server so cookies stay same-origin.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://localhost:3001',
    },
  },
});
