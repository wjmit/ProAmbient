// Checks that the app opens and plays with no internet, and that updates still arrive.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const { ROOT, HOME, answer } = require('./site');

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(() => browser.close());

// Serves the app at its real address. `site.mode` simulates bad connections.
async function serve(t) {
  const site = { url: HOME, mode: 'normal', edit: (html) => html };
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  t.after(() => context.close());
  await context.route(/^https?:/, (route) => {
    if (site.mode === 'hang') return;
    if (site.mode === 'cut') return route.abort('internetdisconnected');
    if (site.mode === 'down') return route.fulfill({ status: 503, body: 'down' });
    if (site.mode === 'portal') return route.fulfill({ contentType: 'text/html', body: '<title>Venue Wi-Fi</title>' });
    return answer(route, HOME, site.edit);
  });
  site.context = context;
  site.page = await context.newPage();
  site.requests = [];
  site.warnings = [];
  context.on('request', (r) => site.requests.push(r.url()));
  site.page.on('console', (m) => { if (['warning', 'error'].includes(m.type())) site.warnings.push(m.text()); });
  site.page.on('pageerror', (e) => site.warnings.push(e.message));
  return site;
}

async function firstVisit(site) {
  await site.page.goto(site.url);
  await site.page.evaluate(() => navigator.serviceWorker.ready);
  await site.page.waitForFunction(() => navigator.serviceWorker.controller);
}

async function looksRight(page) {
  const seen = await page.evaluate(async () => {
    await document.fonts.ready;
    const style = (el) => getComputedStyle(el);
    return {
      fonts: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/["']/g, '')).sort(),
      iconsLeft: document.querySelectorAll('i[data-lucide]').length,
      icons: document.querySelectorAll('svg[data-lucide] > *').length,
      stop: style(document.getElementById('stopAllBtn')).borderTopLeftRadius,
      play: style(document.getElementById('fadeToggleBtn')).backgroundColor,
      hidden: style(document.getElementById('mixPanel')).display,
    };
  });
  assert.deepEqual(seen.fonts, ['Inter', 'JetBrains Mono']);
  assert.equal(seen.iconsLeft, 0);
  assert.ok(seen.icons > 10);
  assert.equal(seen.stop, '12px');
  assert.equal(seen.play, 'rgb(16, 185, 129)');
  assert.equal(seen.hidden, 'none');
}

test('nothing is loaded from any other website', async (t) => {
  const site = await serve(t);
  await firstVisit(site);
  await looksRight(site.page);
  assert.deepEqual(site.requests.filter((u) => !u.startsWith(site.url) && !u.startsWith('data:') && !u.startsWith('blob:')), []);
  assert.deepEqual(site.warnings, []);
});

test('after one visit it opens and plays with no internet', async (t) => {
  const site = await serve(t);
  await firstVisit(site);
  await site.page.close();
  site.mode = 'cut';
  await site.context.setOffline(true);

  for (const address of ['', 'index.html']) {
    const page = await site.context.newPage();
    await page.addInitScript(() => {
      window.contexts = [];
      const Real = window.AudioContext;
      window.AudioContext = class extends Real { constructor(...a) { super(...a); window.contexts.push(this); } };
    });
    await page.goto(site.url + address);
    await looksRight(page);
    assert.ok(!await page.locator('#copyNote').isVisible());
    await page.click('#fadeToggleBtn');
    await page.waitForFunction(() => window.contexts[0]?.state === 'running' && window.contexts[0].currentTime > 0.2);
    await page.close();
  }
});

test('recorded sounds are saved and play with no internet', async (t) => {
  const site = await serve(t);
  await firstVisit(site);
  const count = () => site.page.evaluate(async () => (await (await caches.open('pro-live-pad-1')).keys()).filter((r) => r.url.endsWith('.mp3')).length);
  assert.equal(await count(), 17);
  site.mode = 'cut';
  await site.context.setOffline(true);
  await site.page.reload();
  const played = await site.page.evaluate(async () => {
    const names = [];
    for (const n of ['strings-48', 'strings-36', 'strings-83', 'tex-waves']) {
      const r = await fetch(`sounds/${n}.mp3`).catch(() => null);
      if (r && r.ok) names.push(n, (await new AudioContext().decodeAudioData(await r.arrayBuffer())).duration > 5);
    }
    return names;
  });
  assert.deepEqual(played, ['strings-36', true, 'strings-83', true, 'tex-waves', true]);
});

test('a connection that never answers does not hold the app up', async (t) => {
  const site = await serve(t);
  await firstVisit(site);
  site.mode = 'hang';
  const start = Date.now();
  await site.page.goto(site.url, { waitUntil: 'load' });
  await looksRight(site.page);
  assert.ok(Date.now() - start < 3000);
});

test('a new version appears the next time the app is opened', async (t) => {
  const site = await serve(t);
  await firstVisit(site);
  site.edit = (html) => html.replace('<title>Pro Live Pad', '<title>Pro Live Pad NEW');
  await site.page.goto(site.url);
  assert.doesNotMatch(await site.page.title(), /NEW/);
  await site.page.waitForFunction(async () => {
    const hit = await caches.match(location.href);
    return (await hit.text()).includes('Pro Live Pad NEW');
  });
  await site.page.goto(site.url);
  assert.match(await site.page.title(), /NEW/);
});

test('error pages and Wi-Fi sign-in pages never replace the saved app', async (t) => {
  const site = await serve(t);
  await firstVisit(site);
  for (const mode of ['down', 'portal']) {
    site.mode = mode;
    await site.page.goto(site.url);
    await site.page.waitForTimeout(500);
    await site.page.goto(site.url);
    assert.match(await site.page.title(), /^Pro Live Pad/, mode);
  }
});

test('saved data of other apps on the same address is left alone', async (t) => {
  const site = await serve(t);
  await site.page.goto(site.url + 'manifest.webmanifest');
  await site.page.evaluate(async () => {
    await caches.open('musician-aid-1');
    await caches.open('pro-live-pad-0');
  });
  await firstVisit(site);
  await site.page.waitForFunction(async () => !(await caches.keys()).includes('pro-live-pad-0'));
  assert.deepEqual((await site.page.evaluate(() => caches.keys())).sort(), ['musician-aid-1', 'pro-live-pad-1']);
});

test('the browser accepts it as an installable app', async (t) => {
  const site = await serve(t);
  await firstVisit(site);
  const cdp = await site.context.newCDPSession(site.page);
  const manifest = await cdp.send('Page.getAppManifest');
  assert.deepEqual(manifest.errors, []);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  // Test windows are always private windows, where installing is never offered.
  assert.deepEqual(installabilityErrors.filter((e) => e.errorId !== 'in-incognito'), []);
});

test('every style and icon the page uses is bundled', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'bundle.mjs'), '--check'], { stdio: 'pipe' });
});
