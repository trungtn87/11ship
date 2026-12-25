import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const target = process.env.ZALO_API_TARGET ?? 'http://127.0.0.1:3000';

export default defineConfig({
  root: import.meta.dirname,
  plugins: [
    {
      name: 'zalo-app-config',
      generateBundle() {
        const config = JSON.parse(readFileSync(new URL('./app-config.json', import.meta.url), 'utf8')) as Record<string, unknown>;
        const source = JSON.stringify({ ...config, listCSS: ['app.css'], listSyncJS: ['app.js'], listAsyncJS: [] }, null, 2);
        this.emitFile({ type: 'asset', fileName: 'app-config.json', source });
      },
    },
  ],
  resolve: {
    alias:
      process.env.ZALO_MOCK === '1'
        ? []
        : [
            { find: /^\.\/mock-data\.js$/, replacement: fileURLToPath(new URL('./src/mock-data-off.ts', import.meta.url)) },
            { find: /^\.\/mock-orders\.js$/, replacement: fileURLToPath(new URL('./src/mock-orders-off.ts', import.meta.url)) },
          ],
  },
  publicDir: '../client-shared/public',
  define: {
    __API_BASE__: JSON.stringify(process.env.ZALO_API_BASE ?? ''),
    __MOCK_BUILD__: JSON.stringify(process.env.ZALO_MOCK === '1'),
  },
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
  build: {
    outDir: 'www',
    emptyOutDir: true,
    sourcemap: false,
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        format: 'iife',
        inlineDynamicImports: true,
        entryFileNames: 'app.js',
        assetFileNames: (asset) => (asset.names.some((name) => name.endsWith('.css')) ? 'app.css' : 'assets/[name]-[hash][extname]'),
      },
    },
  },
});
