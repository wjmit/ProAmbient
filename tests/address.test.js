// Checks where the app runs and where it shows the notice instead.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const { ROOT, HOME, answer } = require('./site');

const GOOD = [
  HOME,
  'https://wjmit.github.io/ProAmbient/index.html',
  'https://wjmit.github.io/proambient/',
  'https://wjmit.github.io/ProAmbient/?v=2#setlist',
];
const BAD = [
  'https://example.com/ProAmbient/',
  'https://someone.github.io/ProAmbient/',
  'https://wjmit.github.io.fake.com/ProAmbient/',
  'https://wjmit.github.io/MusicianAid/',
  'https://wjmit.github.io/ProAmbient-copy/',
  'http://localhost:8080/',
  pathToFileURL(path.join(ROOT, 'index.html')).href,
];

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(() => browser.close());

async function open(t, url, { edit, width = 390 } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 844 } });
  t.after(() => context.close());
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  if (url.startsWith('http')) {
    const base = url.split(/[?#]/)[0].replace(/index\.html$/, '');
    await context.route(/^https?:/, (r) => answer(r, base, edit));
  }
  await page.addInitScript(() => {
    window.contexts = 0;
    const Real = window.AudioContext;
    window.AudioContext = class extends Real { constructor(...a) { super(...a); window.contexts += 1; } };
    window.registered = 0;
    if (navigator.serviceWorker) navigator.serviceWorker.register = async () => { window.registered += 1; };
  });
  await page.goto(url);
  return page;
}

// Presses every button in the page, hidden or not.
const pressEverything = (page) => page.evaluate(() => {
  document.querySelectorAll('button').forEach((b) => {
    b.click();
    b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
  });
  return { contexts: window.contexts, registered: window.registered };
});

for (const url of GOOD) {
  test(`runs at ${url}`, async (t) => {
    const page = await open(t, url);
    assert.ok(await page.locator('#fadeToggleBtn').isVisible());
    assert.ok(!await page.locator('#copyNote').isVisible());
    assert.match(await page.title(), /^Pro Live Pad/);
    await page.click('#fadeToggleBtn');
    assert.equal(await page.evaluate(() => window.contexts), 1);
    assert.equal(await page.evaluate(() => window.registered), 1);
    assert.deepEqual(page.errors, []);
  });
}

for (const url of BAD) {
  test(`shows the notice at ${url.startsWith('file:') ? 'a saved file' : url}`, async (t) => {
    const page = await open(t, url);
    assert.ok(!await page.locator('#app').isVisible());
    assert.equal(await page.locator('#copyNote h1').innerText(), 'This is an unofficial copy of Pro Live Pad');
    assert.equal(await page.locator('#copyNote a').getAttribute('href'), HOME);
    assert.equal(await page.title(), 'Unofficial copy');
    assert.equal(await page.locator('#copyNote svg').count(), 1);
    assert.deepEqual(await pressEverything(page), { contexts: 0, registered: 0 });
    assert.deepEqual(page.errors, []);
  });
}

test('the notice fits narrow and wide screens', async (t) => {
  for (const width of [320, 390, 755]) {
    const page = await open(t, 'https://example.com/', { width });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width} px`);
  }
});

test('a preview runs anywhere and says so; the published file is not a preview', async (t) => {
  const line = 'const PREVIEW = false;';
  assert.equal(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').split(line).length, 2);
  const page = await open(t, 'http://localhost:8080/', { edit: (html) => html.replace(line, 'const PREVIEW = true;') });
  assert.ok(await page.locator('#fadeToggleBtn').isVisible());
  assert.match(await page.locator('header').innerText(), /preview/);
  const real = await open(t, HOME);
  assert.doesNotMatch(await real.locator('header').innerText(), /preview/);
});
