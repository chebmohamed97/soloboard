import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const grpcWebTarget = process.env.SOLOBOARD_PROXY_TARGET || 'http://localhost:8081';
const grpcWebProxy = {
  '/soloboard.v1': {
    target: grpcWebTarget,
    changeOrigin: true,
  },
};

// Writes the service worker (sw.js) with the list of files to save. Its version
// covers their content, because the page and the icon keep their names.
const serviceWorker = (): Plugin => ({
  name: 'service-worker',
  apply: 'build',
  writeBundle({ dir }) {
    const files = readdirSync(dir!, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath, entry.name).slice(dir!.length + 1)).filter(file => file !== 'sw.js').sort();
    const source = readFileSync(fileURLToPath(new URL('sw.js', import.meta.url)), 'utf8');
    const hash = createHash('sha256');
    for (const file of files) hash.update(file).update(readFileSync(join(dir!, file)));
    const paths = files.map(file => file === 'index.html' ? '/' : `/${file}`);
    writeFileSync(join(dir!, 'sw.js'), `const VERSION = '${hash.digest('hex').slice(0, 16)}';\nconst FILES = ${JSON.stringify(paths)};\n${source}`);
  },
});

export default defineConfig({
  plugins: [react(), serviceWorker()],
  // The site's security policy refuses fonts written into the CSS.
  build: { assetsInlineLimit: file => file.endsWith('.woff2') ? false : undefined },
  server: { proxy: grpcWebProxy },
  preview: { proxy: grpcWebProxy },
});
