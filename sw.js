// Keeps a full copy of the app on the device, so it opens with no internet.
// The saved copy always opens first, so weak venue Wi-Fi can't hold it up. A newer version is
// fetched in the background and appears the next time the app is opened, never mid-song.
const PREFIX = 'pro-live-pad-';
const CACHE = PREFIX + '1';
const FILES = ['./', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'icons/apple-touch-icon.png'];
// Recordings never change under the same name, so each is fetched once and then kept.
const SOUNDS = [36, 40, 43, 47, 50, 53, 57, 60, 64, 67, 71, 75, 79, 83].map((n) => `sounds/strings-${n}.mp3`)
  .concat([39, 42, 45, 48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81].map((n) => `sounds/aah-${n}.mp3`))
  .concat([42, 48, 54, 60, 66, 72, 78, 84].map((n) => `sounds/ooh-${n}.mp3`))
  .concat(['rain', 'waves', 'wind'].map((n) => `sounds/tex-${n}.mp3`));
const urlOf = (file) => new URL(file, self.registration.scope).href;

async function save(file) {
  const response = await fetch(urlOf(file), { cache: 'no-cache' });
  // Never replace a good copy with an error page or a Wi-Fi sign-in page.
  if (!response.ok || response.redirected) throw new Error(`${file}: ${response.status}`);
  if (file === './' && !(await response.clone().text()).includes('<title>Pro Live Pad')) throw new Error('not the app');
  if (SOUNDS.includes(file) && !(response.headers.get('content-type') || '').startsWith('audio/')) throw new Error(`${file}: not a sound`);
  await (await caches.open(CACHE)).put(urlOf(file), response);
}

// A missing recording must not stop the app itself from being saved; it is tried again next time.
async function saveMissingSounds() {
  const cache = await caches.open(CACHE);
  await Promise.allSettled(SOUNDS.map(async (file) => (await cache.match(urlOf(file))) || save(file)));
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(Promise.all(FILES.map(save)).then(saveMissingSounds));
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
  const file = url === urlOf('index.html') ? './' : [...FILES, ...SOUNDS].find((f) => urlOf(f) === url);
  if (!file) return;
  if (file === './') event.waitUntil(Promise.allSettled(FILES.map(save)).then(saveMissingSounds));
  event.respondWith(caches.open(CACHE)
    .then((cache) => cache.match(urlOf(file)))
    .then((saved) => saved || fetch(event.request)));
});
