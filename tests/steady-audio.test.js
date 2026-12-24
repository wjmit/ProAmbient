// Tablets and phones drop audio (heard as crackle) when the sound is not ready in time. These settings give them slack.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { HOME, answer } = require('./site.js');

async function open(browser, options) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await context.route(/^https?:/, (route) => answer(route));
  await page.addInitScript(() => {
    const Real = window.AudioContext;
    window.seen = {};
    window.AudioContext = function (opts) {
      const ctx = new Real(opts);
      window.seen.hint = opts && opts.latencyHint;
      const connect = AudioNode.prototype.connect;
      window.seen.driven = [];
      AudioNode.prototype.connect = function (to, ...rest) {
        if (to instanceof AudioParam) window.seen.driven.push(to);
        return connect.call(this, to, ...rest);
      };
      return ctx;
    };
  });
  await page.goto(HOME);
  await page.click('#fadeToggleBtn');
  const seen = await page.evaluate(() => ({ hint: window.seen.hint, driven: window.seen.driven.map((p) => p.automationRate) }));
  await context.close();
  return seen;
}

test('steady audio', async (t) => {
  const browser = await chromium.launch();
  try {
    await t.test('a touch device keeps extra audio in hand', async () => {
      assert.equal((await open(browser, { hasTouch: true })).hint, 0.05);
    });
    await t.test('a computer without touch, and an iPhone, keep the quickest response', async () => {
      assert.equal((await open(browser, {})).hint, 'interactive');
      const userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';
      assert.equal((await open(browser, { hasTouch: true, userAgent })).hint, 'interactive');
    });
    await t.test('slow drift is worked out once per block, not for every sample', async () => {
      const { driven } = await open(browser, { hasTouch: true });
      assert.ok(driven.length > 2);
      assert.deepEqual([...new Set(driven)], ['k-rate']);
    });
  } finally {
    await browser.close();
  }
});
