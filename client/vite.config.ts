import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  build: {
    target: 'es2020',
    cssCodeSplit: true,
    modulePreload: {
      resolveDependencies: (_filename, deps) =>
        deps.filter(
          (dep) =>
            !dep.includes('recharts') &&
            !dep.includes('xterm') &&
            !dep.includes('codemirror')
        ),
    },
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) {
            return 'vendor-react';
          }
          if (id.includes('lucide-react')) {
            return 'vendor-icons';
          }
          if (id.includes('recharts') || id.includes('d3-') || id.includes('victory-vendor')) {
            return 'vendor-recharts';
          }
          if (id.includes('@xterm/')) {
            return 'vendor-xterm';
          }
          if (
            id.includes('@codemirror/theme-one-dark') ||
            id.includes('@uiw/react-codemirror') ||
            id.includes('@codemirror/view') ||
            id.includes('@codemirror/state') ||
            id.includes('@codemirror/language') ||
            id.includes('@codemirror/commands') ||
            id.includes('@codemirror/search') ||
            id.includes('@codemirror/autocomplete') ||
            id.includes('@codemirror/lint') ||
            id.includes('@lezer/common') ||
            id.includes('@lezer/highlight') ||
            id.includes('@lezer/lr') ||
            id.includes('/codemirror/')
          ) {
            return 'vendor-codemirror';
          }
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4100',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:4100',
        ws: true,
      },
    },
  },
});
