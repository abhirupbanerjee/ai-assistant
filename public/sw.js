// Cache-version history — bump to evict stale app-shell + static caches
// after a deploy that changed chunk hashes. Without this, the SW serves
// stale cached HTML referencing old /_next/static/chunks/*.js filenames
// that 404 on the new server → ChunkLoadError → ChatWindow ErrorBoundary.
// v9 added BRANDING_UPDATED eviction for manifest + bot-icon caches.
// v10 removes stale slash-command Create list from + menu cache.
// v11 evicts the pre-Save-to-Drive bundle: the 2026-08-05 deploy added the
// SaveToDriveButton + connected-accounts hook, but clients kept running the
// old app-shell JS from the v10 caches so the button never rendered.
// v12 evicts the pre-Artifact-Canvas bundle: the 2026-08-06 deploy added
// react-resizable-panels, ArtifactCanvas, viewer components, and the new
// three-panel layout. Without this bump, returning clients would run the
// old app-shell JS that lacks the canvas components, causing missing-module
// errors and a broken chat layout.
// v13 evicts the pre-header-removal chat shell. The 2026-08-13 deploy moves
// branding and Help into the thread navigation, removes both chat top bars,
// and changes the mobile drawer/FAB layout. Cached v12 HTML or chunks would
// otherwise preserve the obsolete header structure and stale interactions.
// v14 evicts the app shell that reserved a full 64px mobile FAB row above
// active threads. The FABs now overlay chat content while only the device
// status-bar/notch safe area remains reserved in standalone PWA mode.
// v15 evicts the pre-LLM-release app shell. The 2026-10-17 release changed
// model routing/fallbacks and Server Action IDs; cached v14 HTML/chunks carry
// stale action IDs that 404 ("Failed to find Server Action") on the new
// server. Bump required with every deploy that changes build output.
// v16 retires cached signed-in HTML after the workspace redesign.
// v17 restores the original navigation after a cold offline return.
// v18 restores the expandable Operations panel after a disconnect.
const CACHE_VERSION = 'v18';
const STATIC_CACHE = `static-${CACHE_VERSION}`;

// Force immediate activation - critical for fixing broken SWs
self.addEventListener('install', (event) => {
  console.log('[SW] Installing ' + CACHE_VERSION);
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys
        .filter(k => /^(app-shell|static)-v\d+$/.test(k) && !k.endsWith(CACHE_VERSION))
        .map(k => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

// Evict cached manifest + bot-icon entries so a branding icon change is
// visible without a hard reload. Triggered by a postMessage from the
// admin settings save handler (see src/app/api/admin/settings/route.ts
// branding case) OR by any client that detects branding changed.
async function evictBrandingCaches() {
  const keys = await caches.keys();
  await Promise.all(keys.map(async (cacheName) => {
    const cache = await caches.open(cacheName);
    const requests = await cache.keys();
    await Promise.all(requests.map((req) => {
      const u = new URL(req.url);
      // Drop the manifest and any /icons/bot/* PNG so the next fetch
      // re-fetches the branding-selected icon. Keep the static default
      // app icons (icon-192x192.png etc.) and monochrome icons.
      if (u.pathname === '/manifest.webmanifest' || u.pathname.startsWith('/icons/bot/')) {
        return cache.delete(req);
      }
      return Promise.resolve();
    }));
  }));
}

self.addEventListener('message', (event) => {
  if (event.data === 'BRANDING_UPDATED') {
    event.waitUntil(evictBrandingCaches().then(() =>
      self.clients.matchAll().then((clients) =>
        clients.forEach((c) => c.postMessage({ type: 'BRANDING_UPDATED_ACK' }))
      )
    ));
  }
});

// Helper: safely cache a response (only cache valid responses)
function cacheResponse(request, response) {
  // Only cache successful, same-origin responses
  if (!response || response.status !== 200 || response.type !== 'basic') {
    return response;
  }
  // Clone before any async operation
  const responseToCache = response.clone();
  caches.open(STATIC_CACHE).then(cache => {
    cache.put(request, responseToCache);
  });
  return response;
}

// Navigation HTML can carry private workspace identity and versioned chunks.
// Always use the current server response, including redirects and errors.
async function handleNavigation(request) {
  try {
    return await fetch(request, { cache: 'no-store' });
  } catch {
    // Self-contained public fallback. No session, messages, API responses
    // or signed-in HTML ever enter the service worker's cache.
    return new Response(`<!doctype html>
      <html lang="en"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Waiting for connection</title>
      <main style="font:1rem/1.5 system-ui;color:#334155;max-width:26rem;margin:18vh auto;padding:1.5rem">
        <h1>You're offline</h1>
        <p>This page will reopen when you reconnect. You don't need to resend your message.</p>
        <a href="">Try again</a>
      </main>
      <script>window.addEventListener('online', () => location.reload(), {once:true})</script></html>`,
      {status: 503, headers: {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
  }
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // BYPASS ALL API ROUTES - zero risk to existing functionality.
  // (share_target POSTs to /api/share-target and must NOT be intercepted.)
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname.startsWith('/_next/data/')) return;

  // Serve public offline content only if the navigation request fails.
  if (event.request.mode === 'navigate' && event.request.method === 'GET') {
    event.respondWith(handleNavigation(event.request));
    return;
  }

  // Cache static assets (/_next/static/*)
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(
      caches.match(event.request).then(cached =>
        cached || fetch(event.request).then(res => cacheResponse(event.request, res))
      )
    );
    return;
  }

  // Cache icons
  if (url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.match(event.request).then(cached =>
        cached || fetch(event.request).then(res => cacheResponse(event.request, res))
      )
    );
    return;
  }

  // Manifest: network-first (the route sets no-cache headers and embeds a
  // ?v=<branding.updatedAt> bust token on icon srcs). Stale cache is only
  // used if the network is down, so a branding change propagates on the
  // next page load instead of being masked by an old manifest.
  if (url.pathname === '/manifest.webmanifest') {
    event.respondWith(
      fetch(event.request)
        .then((res) => { cacheResponse(event.request, res); return res; })
        .catch(() => caches.match(event.request).then((c) => c || new Response('{}', { status: 503 })))
    );
    return;
  }

  // All other requests pass through without SW intervention
});
