import { fileURLToPath } from 'node:url';
import base from '../frontend/vite.config.ts';
import { mcpUrl } from './helpers/env';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const proxy = { ...base.server?.proxy, '/mcp': { target: mcpUrl } };

export default {
  ...base,
  root: here('../frontend'),
  // Keeps the tests away from any .env file and from the cache of another dev server.
  envDir: here('.'),
  cacheDir: here('.vite'),
  server: {
    ...base.server,
    proxy,
    // Reloading a page because a source file changed would break a running test.
    hmr: false,
  },
  // What the tests run against.
  build: { outDir: here('.generated/app'), emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  preview: { ...base.preview, proxy },
};
