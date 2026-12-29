// The service worker, which opens the app without a connection. The build adds
// the two constants VERSION and FILES in front of it (vite.config.ts), so every
// build is a new version for the browser.
const cacheName = `soloboard-${VERSION}`;

// All files of one build are saved, or none.
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(FILES)));
  // Does not wait for old tabs to close, so that an old version is not kept.
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(names => Promise.all(names.filter(name => name !== cacheName).map(name => caches.delete(name)))));
});

const saved = async path => (await caches.open(cacheName)).match(path, { ignoreVary: true });

// The server decides which version opens. The saved one is only for when it
// cannot be reached, or when the proxy in front of it says so.
async function openPage(request) {
  const response = await fetch(request).catch(() => null);
  if (response && response.status < 500) return response;
  return await saved('/') ?? response ?? Response.error();
}

self.addEventListener('fetch', event => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  // Everything not answered here goes to the network as if this file did not
  // exist: above all signing in, the API and agents.
  if (request.method !== 'GET' || origin !== self.location.origin || /^\/(auth|mcp)(\/|$)/.test(pathname)) return;
  if (request.mode === 'navigate') event.respondWith(openPage(request));
  // The name of a built file changes with its content, so a saved one is never old.
  else if (FILES.includes(pathname)) event.respondWith(saved(pathname).then(file => file ?? fetch(request)));
});
