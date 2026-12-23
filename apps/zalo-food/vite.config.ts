import { defineConfig } from 'vite';
import { mockApi } from './dev/mock-api.js';

const target = process.env.ZALO_API_TARGET ?? 'http://127.0.0.1:3000';

export default defineConfig({
  root: import.meta.dirname,
  plugins: process.env.ZALO_MOCK === '1' ? [mockApi()] : [],
  publicDir: '../client-shared/public',
  define: { __API_BASE__: JSON.stringify(process.env.ZALO_API_BASE ?? '') },
  server: {
    port: 5174,
    proxy: {
      '/v1': {
        target,
        changeOrigin: true,
        secure: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (request) => {
            if (request.method !== 'GET') {
              request.destroy(new Error('read-only proxy'));
            }
          });
        },
      },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false },
});
