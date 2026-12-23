// Checks the code paths that let the pad play while an iPhone is on silent.
// Chromium has no silent switch, so the iOS-only parts are simulated here.
// Only a real iPhone can confirm that sound comes out.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const PAGE = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;
const IPHONE = (v) => `Mozilla/5.0 (iPhone; CPU iPhone OS ${v}_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${v}.0 Mobile/15E148 Safari/604.1`;
const ANDROID = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

let browser;
test.before(async () => {
  browser = await chromium.launch({ args: ['--autoplay-policy=user-gesture-required'] });
});
test.after(() => browser.close());

async function open(t, { userAgent, audioSession }) {
  const context = await browser.newContext({ userAgent, hasTouch: true, viewport: { width: 390, height: 844 } });
  t.after(() => context.close());
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  // The styling and icon scripts are not needed here.
  await page.route(/^https?:/, (r) => r.fulfill({
    contentType: 'text/javascript',
    body: r.request().url().includes('tailwind') ? 'window.tailwind = {};' : '',
  }));
  await page.addInitScript((hasSession) => {
    const session = { type: 'auto' };
    Object.defineProperty(navigator, 'audioSession', { configurable: true, value: session });
    if (!hasSession) {
      delete navigator.audioSession;
      delete Navigator.prototype.audioSession;
    }
    window.contexts = [];
    window.typeAtCreation = [];
    const Real = window.AudioContext;
    window.AudioContext = class extends Real {
      constructor(...a) {
        super(...a);
        window.contexts.push(this);
        window.typeAtCreation.push(session.type);
      }
    };
    window.plays = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      window.plays.push(this);
      return play.call(this);
    };
  }, audioSession);
  await page.goto(PAGE);
  await page.addStyleTag({ content: '.hidden { display: none !important }' });
  return page;
}

const ctxRunning = (page) => page.waitForFunction(() => window.contexts[0]?.state === 'running', null, { timeout: 3000 });
const silentLoopPlaying = (page) => page.waitForFunction(() => {
  const a = window.plays[0];
  return a && !a.paused && a.currentTime > 0;
}, null, { timeout: 3000 });

test('newer iPhone: asks for the playback session before audio is created', async (t) => {
  const page = await open(t, { userAgent: IPHONE(18), audioSession: true });
  await page.tap('#fadeToggleBtn');
  await ctxRunning(page);
  assert.deepEqual(await page.evaluate(() => window.typeAtCreation), ['playback']);
  assert.equal(await page.evaluate(() => window.plays.length), 0, 'no silent track needed');
  assert.deepEqual(page.errors, []);
});

test('older iPhone: loops a silent, unmuted track alongside the synth', async (t) => {
  const page = await open(t, { userAgent: IPHONE(15), audioSession: false });
  await page.tap('#fadeToggleBtn');
  await ctxRunning(page);
  await silentLoopPlaying(page);
  const a = await page.evaluate(() => {
    const el = window.plays[0];
    return { loop: el.loop, muted: el.muted, volume: el.volume };
  });
  assert.deepEqual(a, { loop: true, muted: false, volume: 1 });
  assert.deepEqual(page.errors, []);
});

test('older iPhone: silent track stops in the background and returns after', async (t) => {
  const page = await open(t, { userAgent: IPHONE(15), audioSession: false });
  await page.tap('#fadeToggleBtn');
  await silentLoopPlaying(page);
  const setHidden = (h) => page.evaluate((v) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: v });
    document.dispatchEvent(new Event('visibilitychange'));
  }, h);
  await setHidden(true);
  assert.equal(await page.evaluate(() => window.plays[0].paused), true);
  await setHidden(false);
  await silentLoopPlaying(page);
});

test('first touch on a chord pad makes sound once the finger lifts', async (t) => {
  for (const [userAgent, audioSession] of [[IPHONE(18), true], [IPHONE(15), false]]) {
    const page = await open(t, { userAgent, audioSession });
    await page.tap('#tabChordsBtn');
    // Clear the activation left by the tab tap, so the pad is the first real gesture.
    await page.evaluate(() => {
      const r = AudioContext.prototype.resume;
      window.released = false;
      AudioContext.prototype.resume = function () {
        return window.released ? r.call(this) : Promise.reject(new Error('needs a gesture'));
      };
      const p = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        return window.released ? p.call(this) : Promise.reject(new Error('needs a gesture'));
      };
      const Tracked = window.AudioContext;
      window.AudioContext = class extends Tracked {
        constructor() { super(); this.suspend(); }
      };
      window.addEventListener('touchend', () => { window.released = true; }, true);
      document.querySelectorAll('#padGrid button').forEach((b) =>
        b.addEventListener('pointerdown', () => b.addEventListener('touchend', () => { window.released = true; }, true), true));
    });
    await page.locator('#padGrid button').first().tap();
    await ctxRunning(page);
    if (!audioSession) await silentLoopPlaying(page);
    assert.deepEqual(page.errors, []);
  }
});

test('comes back after iOS interrupts audio, such as a phone call', async (t) => {
  const page = await open(t, { userAgent: IPHONE(18), audioSession: true });
  await page.tap('#fadeToggleBtn');
  await ctxRunning(page);
  const resumed = await page.evaluate(() => {
    const c = window.contexts[0];
    let n = 0;
    Object.defineProperty(c, 'state', { configurable: true, value: 'interrupted' });
    c.resume = () => { n++; return Promise.resolve(); };
    document.dispatchEvent(new Event('visibilitychange'));
    const onReturn = n;
    document.getElementById('fadeToggleBtn').click();
    return { onReturn, onTap: n - onReturn };
  });
  assert.ok(resumed.onReturn >= 1, 'resumes when the page is shown again');
  assert.ok(resumed.onTap >= 1, 'resumes on the next tap');
});

test('Android and desktop: plays as before, with no silent track', async (t) => {
  const page = await open(t, { userAgent: ANDROID, audioSession: false });
  await page.tap('#fadeToggleBtn');
  await ctxRunning(page);
  assert.equal(await page.evaluate(() => window.plays.length), 0);
  assert.deepEqual(page.errors, []);
});
