// Keeps a full copy of the app on the device, so it opens with no internet.
// The saved copy always opens first, so weak venue Wi-Fi can't hold it up. A newer version is
// fetched in the background and appears the next time the app is opened, never mid-song.
const PREFIX = 'pro-live-pad-';
const CACHE = PREFIX + '1';
const FILES = ['./', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'icons/apple-touch-icon.png'];
const urlOf = (file) => new URL(file, self.registration.scope).href;

async function save(file) {
  const response = await fetch(urlOf(file), { cache: 'no-cache' });
  // Never replace a good copy with an error page or a Wi-Fi sign-in page.
  if (!response.ok || response.redirected) throw new Error(`${file}: ${response.status}`);
  if (file === './' && !(await response.clone().text()).includes('<title>Pro Live Pad')) throw new Error('not the app');
  await (await caches.open(CACHE)).put(urlOf(file), response);
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(Promise.all(FILES.map(save)));
});

self.addEventListener('activate', (event) => {
  // Other apps on this address share the same storage, so clear only this app's old copies.
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((n) => n.startsWith(PREFIX) && n !== CACHE).map((n) => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = event.request.url.split(/[?#]/)[0];
  const file = url === urlOf('index.html') ? './' : FILES.find((f) => urlOf(f) === url);
  if (!file) return;
  if (file === './') event.waitUntil(Promise.allSettled(FILES.map(save)));
  event.respondWith(caches.open(CACHE)
    .then((cache) => cache.match(urlOf(file)))
    .then((saved) => saved || fetch(event.request)));
});
