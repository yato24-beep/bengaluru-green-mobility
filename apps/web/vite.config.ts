import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The product name lives in exactly one file: `service.name` in
 * apps/api/src/config/model.config.json. The web build reads it here, so the page
 * title, the manifest and the bundle all carry the same value. `%BRAND_NAME%` in
 * index.html and manifest.template.json is replaced at build and serve time.
 */
const MODEL_CONFIG_URL = new URL('../api/src/config/model.config.json', import.meta.url);
const model = JSON.parse(readFileSync(MODEL_CONFIG_URL, 'utf8')) as { service: { name: string } };
const BRAND_NAME = model.service.name;

const MANIFEST_TEMPLATE = readFileSync(new URL('./manifest.template.json', import.meta.url), 'utf8');
const manifest = MANIFEST_TEMPLATE.replaceAll('%BRAND_NAME%', BRAND_NAME);

function brand(): Plugin {
  return {
    name: 'zephyr-brand',
    transformIndexHtml: (html) => html.replaceAll('%BRAND_NAME%', BRAND_NAME),
    // The dev server has no dist folder, so answer the manifest request directly.
    configureServer(server) {
      server.middlewares.use('/manifest.webmanifest', (_request, response) => {
        response.setHeader('Content-Type', 'application/manifest+json');
        response.end(manifest);
      });
    },
    // public/ no longer holds a manifest, so this is the only copy in dist.
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: manifest });
    },
  };
}

export default defineConfig({
  plugins: [brand(), react()],
  define: {
    __BRAND_NAME__: JSON.stringify(BRAND_NAME),
  },
  // The workspace keeps one .env at the repo root; Vite otherwise reads apps/web/.env.
  envDir: '../../',
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false,
  },
  build: {
    target: 'es2020',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          maplibre: ['maplibre-gl'],
        },
      },
    },
  },
});
