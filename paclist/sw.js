'use strict';

const version = 'be5a9698cb7aa33d0e1516068129a2a5de93e8cd4ebec8a71162fff5bbc8ab14';
const cachePrefix = 'paclist-shell-v1-';
const cacheName = cachePrefix + version;
const scope = new URL(self.registration.scope);
const offlineURL = new URL('offline.html', scope).href;
const navigationTimeout = 3000;

function cachedShell() {
  return caches.match(offlineURL, { cacheName });
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    if (scope.pathname !== '/paclist/' || !/^[0-9a-fA-F]{64}$/.test(version)) {
      throw new Error('Invalid PacList scope or shell version');
    }

    const response = await fetch(offlineURL, {
      mode: 'same-origin',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
    });
    if (!response.ok) {
      throw new Error('PacList offline page fetch failed');
    }

    const bytes = await response.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(digest), byte =>
      byte.toString(16).padStart(2, '0')
    ).join('');
    if (hex !== version.toLowerCase()) {
      throw new Error('PacList offline page digest mismatch');
    }

    const cache = await caches.open(cacheName);
    // Rebuild from decoded bytes: a compressed response's length/encoding no
    // longer describes the body supplied by Fetch.
    await cache.put(offlineURL, new Response(bytes, { headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    }}));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith(cachePrefix) && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

async function navigate(request) {
  const controller = new AbortController();
  let timer;
  let networkResponse;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('PacList navigation timed out'));
        controller.abort();
      }, navigationTimeout);
    });
    networkResponse = await Promise.race([
      fetch(request, { signal: controller.signal }),
      deadline,
    ]);
    if (networkResponse.status < 500 || networkResponse.status >= 600) {
      return networkResponse;
    }
  } catch {
    // Use the validated offline page when navigation fails.
  } finally {
    clearTimeout(timer);
  }

  const offline = await cachedShell().catch(() => undefined);
  if (offline) {
    // Keep the navigation URL as the document URL.
    return new Response(offline.body, {
      status: offline.status,
      statusText: offline.statusText,
      headers: offline.headers,
    });
  }
  return networkResponse || Response.error();
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;

  const url = new URL(request.url);
  if (url.origin !== scope.origin) return;
  if (url.pathname !== '/paclist/' && url.pathname !== '/paclist/index.html' && url.pathname !== '/paclist/offline.html') return;

  event.respondWith(navigate(request));
});

self.addEventListener('message', event => {
  const port = event.ports[0];
  if (event.data?.type !== 'paclist-probe' || !port) return;

  event.waitUntil((async () => {
    const shell = await cachedShell().catch(() => undefined);
    port.postMessage({ ready: Boolean(shell), version });
  })());
});
