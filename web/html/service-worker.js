const CACHE_VERSION = 'ctrltab-v6';
const STATIC_ASSETS = [
    '/',
    '/index.html',
    '/style.css',
    '/i18n.js',
    '/app.js',
    '/manifest.json',
    '/icons/favicon.svg',
    '/icons/ctrltab-logo.png',
    '/themes/oled/oled.css',
    '/themes/cyberpunk/cyberpunk.css',
    '/themes/batman/batman.css'
];

// Install: cache static assets
self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_VERSION)
            .then(cache => cache.addAll(STATIC_ASSETS))
            .then(() => self.skipWaiting())
    );
});

// Activate: clean up old caches
self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(
                keys.filter(key => key !== CACHE_VERSION)
                    .map(key => caches.delete(key))
            ))
            .then(() => self.clients.claim())
    );
});

// Answer for API calls while the network is down. The header tells the app that this
// is not the server speaking, so it never treats it as a signed-out session.
function offlineApiResponse() {
    return new Response(
        JSON.stringify({ error: 'You are offline', code: 'offline' }),
        { status: 503, headers: { 'Content-Type': 'application/json', 'X-Ctrltab-Offline': '1' } }
    );
}

// Fetch: network-only for the API (user-specific data), network-first for static assets
self.addEventListener('fetch', event => {
    const request = event.request;
    const url = new URL(request.url);

    // Only this site's own files; favicons and fonts from other sites go straight to the network
    if (url.origin !== self.location.origin) return;

    if (url.pathname.startsWith('/api/')) {
        // A full page load of an API URL is left to the browser
        if (request.mode === 'navigate') return;
        event.respondWith(fetch(request).catch(offlineApiResponse));
        return;
    }

    if (request.method !== 'GET') return;

    // Never cache login page or login.js
    if (url.pathname === '/login.html' || url.pathname === '/login.js') return;

    // Always fetch the latest, fall back to the cache when offline. Only real successes are
    // cached, so an error page during a deploy never replaces the cached app.
    event.respondWith(
        fetch(request)
            .then(response => {
                if (response.ok && response.type === 'basic') {
                    const clone = response.clone();
                    caches.open(CACHE_VERSION).then(cache => cache.put(request, clone));
                }
                return response;
            })
            .catch(() => caches.match(request).then(cached => cached || Response.error()))
    );
});
