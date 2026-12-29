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

// Only for other sites, so the service worker does not save it.
const previewImage = 'link-preview.png';

// Writes the service worker (sw.js) with the list of files to save. Its version
// covers their content, because the page and the icon keep their names.
const serviceWorker = (): Plugin => ({
  name: 'service-worker',
  apply: 'build',
  writeBundle({ dir }) {
    const files = readdirSync(dir!, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath, entry.name).slice(dir!.length + 1)).filter(file => file !== 'sw.js' && file !== previewImage).sort();
    const source = readFileSync(fileURLToPath(new URL('sw.js', import.meta.url)), 'utf8');
    const hash = createHash('sha256');
    for (const file of files) hash.update(file).update(readFileSync(join(dir!, file)));
    const paths = files.map(file => file === 'index.html' ? '/' : `/${file}`);
    writeFileSync(join(dir!, 'sw.js'), `const VERSION = '${hash.digest('hex').slice(0, 16)}';\nconst FILES = ${JSON.stringify(paths)};\n${source}`);
  },
});

// The picture and address of a link preview have to be absolute, so they are only
// there if the address of the site is set.
const linkPreview = (): Plugin => {
  let site = '';
  return {
    name: 'link-preview',
    configResolved({ env }) { site = String(env.VITE_SITE_URL || '').replace(/\/+$/, ''); },
    transformIndexHtml: () => site ? [
      ...Object.entries({ 'og:url': `${site}/`, 'og:image': `${site}/${previewImage}`, 'og:image:width': '1200', 'og:image:height': '630', 'og:image:alt': 'A SoloBoard project with tasks in four columns' })
        .map(([property, content]) => ({ tag: 'meta', attrs: { property, content }, injectTo: 'head' as const })),
      { tag: 'meta', attrs: { name: 'twitter:card', content: 'summary_large_image' }, injectTo: 'head' as const },
    ] : [],
  };
};

export default defineConfig({
  plugins: [react(), linkPreview(), serviceWorker()],
  // The site's security policy refuses fonts written into the CSS.
  build: { assetsInlineLimit: file => file.endsWith('.woff2') ? false : undefined },
  server: { proxy: grpcWebProxy },
  preview: { proxy: grpcWebProxy },
});
